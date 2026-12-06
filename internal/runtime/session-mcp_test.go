package runtime

import (
	"context"
	"github.com/migueel15/dory/internal/harness/claude"
	"github.com/migueel15/dory/internal/harness/codex"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/config"
	"github.com/migueel15/dory/internal/data"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestPrepareMCP(t *testing.T) {
	const secret = "test-node-secret"
	srv := sdk.NewServer(&sdk.Implementation{Name: "dory", Version: "test"}, nil)
	sdk.AddTool(srv, &sdk.Tool{Name: "browser_tabs"}, func(_ context.Context, _ *sdk.CallToolRequest, _ struct{}) (*sdk.CallToolResult, any, error) {
		return nil, struct{}{}, nil
	})
	mcp := sdk.NewStreamableHTTPHandler(func(*http.Request) *sdk.Server { return srv }, &sdk.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	server := httptest.NewServer(auth.Middleware(nil, config.Config{}, secret)(mcp))
	defer server.Close()

	m := NewManager(nil, nil, "", t.TempDir(), testNodeState(t), nil, codex.Codex{}, claude.Claude{})
	m.MCPURL, m.MCPToken = server.URL+"/mcp", secret
	turn := Turn{ThreadID: "one", Text: "continúa"}
	if err := m.prepareMCP(t.Context(), data.Thread{ID: "one", Provider: "codex"}, &turn); err != nil {
		t.Fatal(err)
	}
	if turn.Text != "continúa" || !strings.HasPrefix(turn.Instructions, "# Dory") || strings.Contains(turn.Instructions, "## Browser") {
		t.Fatalf("instructions must travel apart from the prompt: %q", turn.Text)
	}
	if _, err := checkMCP(t.Context(), server.URL+"/mcp?thread=two", turn.MCPToken); err == nil || !strings.Contains(err.Error(), "HTTP 401") {
		t.Fatalf("credential accepted for the wrong thread: %v", err)
	}
	server.Close()
	if err := m.prepareMCP(t.Context(), data.Thread{ID: "one", Provider: "claude"}, &turn); err == nil || !strings.Contains(err.Error(), "claude: MCP de Dory") {
		t.Fatalf("unexpected connection error: %v", err)
	}
}

func TestPrepareMCPDeferredExposure(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"get_task"}]}}`))
	}))
	defer server.Close()

	m := NewManager(nil, nil, "", t.TempDir(), testNodeState(t), nil, codex.Codex{}, claude.Claude{})
	m.MCPURL, m.MCPToken = server.URL+"/mcp?existing=1", "test-node-secret"
	m.MCPDeferredTools = func() bool { return true }

	codex := Turn{ThreadID: "one"}
	if err := m.prepareMCP(t.Context(), data.Thread{ID: "one", Provider: "codex"}, &codex); err != nil {
		t.Fatal(err)
	}
	if q := mustQuery(t, codex.MCPURL); q.Get("tools") != "deferred" || q.Get("existing") != "1" || q.Get("thread") != "one" {
		t.Fatalf("codex must get the deferred exposure, got %q", codex.MCPURL)
	}
	if !strings.Contains(codex.Instructions, "tool_search") {
		t.Fatal("deferred instructions must explain tool_search")
	}

	// Claude Code defers tools natively, so it keeps the full catalog.
	claudeTurn := Turn{ThreadID: "one"}
	if err := m.prepareMCP(t.Context(), data.Thread{ID: "one", Provider: "claude"}, &claudeTurn); err != nil {
		t.Fatal(err)
	}
	if q := mustQuery(t, claudeTurn.MCPURL); q.Has("tools") {
		t.Fatalf("claude must keep the full catalog, got %q", claudeTurn.MCPURL)
	}

	// The setting off gives every harness the full catalog.
	m.MCPDeferredTools = func() bool { return false }
	off := Turn{ThreadID: "one"}
	if err := m.prepareMCP(t.Context(), data.Thread{ID: "one", Provider: "codex"}, &off); err != nil {
		t.Fatal(err)
	}
	if q := mustQuery(t, off.MCPURL); q.Has("tools") {
		t.Fatalf("deferred exposure must follow the setting, got %q", off.MCPURL)
	}
	if strings.Contains(off.Instructions, "tool_search") {
		t.Fatal("full catalog instructions must not explain tool_search")
	}
}

func mustQuery(t *testing.T, raw string) url.Values {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return u.Query()
}

func TestBuildInstructions(t *testing.T) {
	got := buildInstructions("claude", "opus", []string{"subagent_spawn", "subagent_status", "subagent_cancel", "device_list"}, true, false, false, "")
	if !strings.Contains(got, "through claude, as opus") || !strings.Contains(got, "ToolSearch") {
		t.Fatalf("missing runtime header: %q", got)
	}
	if !strings.Contains(got, "## Subagents") {
		t.Fatal("offered tools lack their guidance")
	}
	if strings.Contains(got, "## Devices") || strings.Contains(got, "## Threads") {
		t.Fatal("guidance sent for tools the catalog does not offer")
	}
	if strings.Contains(buildInstructions("codex", "", nil, false, false, false, ""), "ToolSearch") {
		t.Fatal("ToolSearch hint is only for Claude Code")
	}
}
