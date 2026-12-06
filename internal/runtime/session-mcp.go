package runtime

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/migueel15/dory/internal/i18n"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/domain/threadmode"
)

// prepareMCP uses the same connection and guidance for new and resumed turns.
// The guidance, built from the tools the catalog offers, travels in Turn.Instructions; each provider delivers it once per
// session through its system channel, so user messages stay clean.
func (m *Manager) prepareMCP(ctx context.Context, thread data.Thread, turn *Turn) error {
	provider := thread.Provider
	if m.MCPURL == "" {
		return nil
	}
	endpoint, err := url.Parse(m.MCPURL)
	if err != nil {
		return fmt.Errorf(i18n.Text("runtime.url_mcp_dory_no"), provider)
	}
	query := endpoint.Query()
	query.Set("thread", turn.ThreadID)
	endpoint.RawQuery = query.Encode()
	turn.MCPURL = endpoint.String()
	turn.MCPToken = auth.AgentMCPToken(m.MCPToken, turn.ThreadID)
	// The catalog is always read whole, so the guidance covers every tool the
	// harness can discover, even when it starts with the deferred exposure.
	tools, err := checkMCP(ctx, turn.MCPURL, turn.MCPToken)
	if err != nil {
		return fmt.Errorf("%s: MCP de Dory: %w", provider, err)
	}
	caps := m.registry.Capabilities(provider)
	deferred := !caps.DeferredTools && m.MCPDeferredTools != nil && m.MCPDeferredTools()
	if deferred {
		query = endpoint.Query()
		query.Set("tools", "deferred")
		endpoint.RawQuery = query.Encode()
		turn.MCPURL = endpoint.String()
	}
	chat := !threadmode.ProfileFor(threadmode.Of(thread.Mode)).Workspace
	general := ""
	if chat {
		general = m.userGeneral(ctx)
	}
	turn.Instructions = buildInstructions(provider, turn.Model, tools, caps.DeferredTools, deferred, chat, general)
	if card := m.threadContext(ctx, thread, turn.Dir); card != "" {
		turn.Instructions += "\n\n" + card
	}
	return nil
}

func checkMCP(ctx context.Context, endpoint, token string) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	// Dory's stateless JSON transport accepts tools/list without a session.
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	if err != nil {
		return nil, errors.New(i18n.Text("runtime.url_no_valida"))
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+token)
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return nil, errors.New(i18n.Text("runtime.servidor_no_responde"))
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf(i18n.Text("runtime.catalogo_devolvio_http"), res.StatusCode)
	}
	var catalog struct {
		Result struct {
			Tools []struct{ Name string }
		}
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&catalog); err != nil || len(catalog.Result.Tools) == 0 {
		return nil, errors.New(i18n.Text("runtime.catalogo_herramientas_no_esta"))
	}
	names := make([]string, 0, len(catalog.Result.Tools))
	for _, tool := range catalog.Result.Tools {
		names = append(names, tool.Name)
	}
	return names, nil
}
