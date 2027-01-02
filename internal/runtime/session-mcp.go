package runtime

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/migueel15/dory/internal/i18n"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/domain/threadmode"
	"github.com/migueel15/dory/internal/workspace"
)

// prepareMCP uses the same connection and guidance for new and resumed turns.
// The guidance, built from the tools the catalog offers, travels in Turn.Instructions; each provider delivers it once per
// session through its system channel, so user messages stay clean.
func (m *Manager) prepareMCP(ctx context.Context, thread data.Thread, turn *Turn) (func(), error) {
	provider := thread.Provider
	if m.MCPURL == "" {
		return func() {}, nil
	}
	endpoint, err := url.Parse(m.MCPURL)
	if err != nil {
		return nil, fmt.Errorf(i18n.Text("runtime.url_mcp_dory_no"), provider)
	}
	query := endpoint.Query()
	query.Set("thread", turn.ThreadID)
	endpoint.RawQuery = query.Encode()
	turn.MCPURL = endpoint.String()
	turn.MCPToken = auth.AgentMCPToken(m.MCPToken, turn.ThreadID)
	// The catalog is always read whole, so the guidance covers every tool the
	// harness can discover, even when it starts with the deferred exposure.
	// External connectors are skipped here so slow cold-starts do not trip the
	// probe timeout; turn.MCPURL keeps them for the harness.
	probe := *endpoint
	probeQuery := probe.Query()
	probeQuery.Set("connectors", "none")
	probe.RawQuery = probeQuery.Encode()
	tools, err := checkMCP(ctx, probe.String(), turn.MCPToken)
	if err != nil {
		return nil, fmt.Errorf("%s: MCP de Dory: %w", provider, err)
	}
	caps := m.registry.Capabilities(provider)
	wantDeferred := m.MCPDeferredTools != nil && m.MCPDeferredTools()
	turn.MCPDeferred = wantDeferred
	deferred := !caps.DeferredTools && wantDeferred
	if deferred {
		query = endpoint.Query()
		query.Set("tools", "deferred")
		endpoint.RawQuery = query.Encode()
		turn.MCPURL = endpoint.String()
	}
	nativeDeferred := caps.DeferredTools && wantDeferred
	chat := !threadmode.ProfileFor(threadmode.Of(thread.Mode)).Workspace
	general := ""
	repoWorkflow := ""
	if chat {
		general = m.userGeneral(ctx)
	} else {
		repoWorkflow = readRepoWorkflow(ctx, turn.Dir)
	}
	if IsCaptain(thread) {
		turn.Instructions = m.captainInstructions(provider, turn.Model, tools, nativeDeferred, deferred, thread)
	} else {
		turn.Instructions = buildInstructions(provider, turn.Model, tools, nativeDeferred, deferred, chat, general, repoWorkflow)
		if cap, ok := m.owningCaptain(ctx, thread); ok {
			if sec := teamInstructionsSection(cap); sec != "" {
				turn.Instructions += sec
			}
		}
	}
	return m.applyThreadState(ctx, thread, turn), nil
}

// readRepoWorkflow returns the trimmed contents of .dory/workflow.md in the
// repository root (or dir when not inside a git repository), or "" if absent.
func readRepoWorkflow(ctx context.Context, dir string) string {
	if dir == "" {
		return ""
	}
	root := workspace.RepoRoot(ctx, dir)
	if root == "" {
		root = dir
	}
	raw, err := os.ReadFile(filepath.Join(root, ".dory", "workflow.md"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(raw))
}

const checkMCPMaxAttempts = 3

var (
	checkMCPAttemptTimeout = 3 * time.Second
	checkMCPRetryDelay     = 150 * time.Millisecond
)

func checkMCP(ctx context.Context, endpoint, token string) ([]string, error) {
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	for attempt := 0; attempt < checkMCPMaxAttempts; attempt++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		names, retryable, err := checkMCPOnce(ctx, client, endpoint, token)
		if err == nil {
			return names, nil
		}
		if !retryable || attempt == checkMCPMaxAttempts-1 {
			return nil, err
		}
		delay := time.Duration(attempt+1) * checkMCPRetryDelay
		if delay > 0 {
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil, ctx.Err()
			case <-timer.C:
			}
		}
	}
	return nil, errors.New(i18n.Text("runtime.servidor_no_responde"))
}

func checkMCPOnce(ctx context.Context, client *http.Client, endpoint, token string) ([]string, bool, error) {
	attemptCtx, cancel := context.WithTimeout(ctx, checkMCPAttemptTimeout)
	defer cancel()
	// Dory's stateless JSON transport accepts tools/list without a session.
	req, err := http.NewRequestWithContext(attemptCtx, http.MethodPost, endpoint, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	if err != nil {
		return nil, false, errors.New(i18n.Text("runtime.url_no_valida"))
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, false, ctx.Err()
		}
		return nil, isTransientCheckMCPError(err), errors.New(i18n.Text("runtime.servidor_no_responde"))
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, false, fmt.Errorf(i18n.Text("runtime.catalogo_devolvio_http"), res.StatusCode)
	}
	var catalog struct {
		Result struct {
			Tools []struct{ Name string }
		}
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&catalog); err != nil || len(catalog.Result.Tools) == 0 {
		return nil, false, errors.New(i18n.Text("runtime.catalogo_herramientas_no_esta"))
	}
	names := make([]string, 0, len(catalog.Result.Tools))
	for _, tool := range catalog.Result.Tools {
		names = append(names, tool.Name)
	}
	return names, false, nil
}

func isTransientCheckMCPError(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return true
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) {
		return true
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		return dnsErr.Timeout() || dnsErr.Temporary()
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) && urlErr.Timeout() {
		return true
	}
	return false
}
