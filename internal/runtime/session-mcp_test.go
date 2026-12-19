package runtime

import (
	"context"
	"errors"
	"github.com/migueel15/dory/internal/harness/claude"
	"github.com/migueel15/dory/internal/harness/codex"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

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

func withFastCheckMCPTimers(t *testing.T, timeout, delay time.Duration) {
	t.Helper()
	prevTimeout, prevDelay := checkMCPAttemptTimeout, checkMCPRetryDelay
	checkMCPAttemptTimeout, checkMCPRetryDelay = timeout, delay
	t.Cleanup(func() {
		checkMCPAttemptTimeout, checkMCPRetryDelay = prevTimeout, prevDelay
	})
}

func TestCheckMCPRetriesTransientConnectionError(t *testing.T) {
	withFastCheckMCPTimers(t, 200*time.Millisecond, 5*time.Millisecond)
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if attempts.Add(1) < 3 {
			if hj, ok := w.(http.Hijacker); ok {
				if conn, _, err := hj.Hijack(); err == nil {
					_ = conn.Close()
					return
				}
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"get_task"}]}}`))
	}))
	defer server.Close()

	tools, err := checkMCP(t.Context(), server.URL, "token")
	if err != nil {
		t.Fatalf("expected retry to succeed, got %v", err)
	}
	if got := attempts.Load(); got != 3 {
		t.Fatalf("expected 3 attempts, got %d", got)
	}
	if len(tools) != 1 || tools[0] != "get_task" {
		t.Fatalf("unexpected tools: %v", tools)
	}
}

func TestCheckMCPRetriesAttemptTimeout(t *testing.T) {
	withFastCheckMCPTimers(t, 40*time.Millisecond, 5*time.Millisecond)
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if attempts.Add(1) == 1 {
			select {
			case <-r.Context().Done():
			case <-time.After(300 * time.Millisecond):
			}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"search"}]}}`))
	}))
	defer server.Close()

	tools, err := checkMCP(t.Context(), server.URL, "token")
	if err != nil {
		t.Fatalf("expected retry after timeout to succeed, got %v", err)
	}
	if got := attempts.Load(); got != 2 {
		t.Fatalf("expected 2 attempts, got %d", got)
	}
	if len(tools) != 1 || tools[0] != "search" {
		t.Fatalf("unexpected tools: %v", tools)
	}
}

func TestCheckMCPReturnsErrorAfterExhaustingAttempts(t *testing.T) {
	withFastCheckMCPTimers(t, 50*time.Millisecond, 5*time.Millisecond)
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		if hj, ok := w.(http.Hijacker); ok {
			if conn, _, err := hj.Hijack(); err == nil {
				_ = conn.Close()
				return
			}
		}
	}))
	defer server.Close()

	_, err := checkMCP(t.Context(), server.URL, "token")
	if err == nil {
		t.Fatal("expected error after exhausting retries")
	}
	if got := attempts.Load(); got != checkMCPMaxAttempts {
		t.Fatalf("expected %d attempts, got %d", checkMCPMaxAttempts, got)
	}
}

func TestCheckMCPDoesNotRetryPermanentErrors(t *testing.T) {
	withFastCheckMCPTimers(t, 200*time.Millisecond, 5*time.Millisecond)

	t.Run("http status error", func(t *testing.T) {
		var attempts atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			attempts.Add(1)
			http.Error(w, "unauthorized", http.StatusUnauthorized)
		}))
		defer server.Close()

		_, err := checkMCP(t.Context(), server.URL, "token")
		if err == nil || !strings.Contains(err.Error(), "HTTP 401") {
			t.Fatalf("expected HTTP 401 error, got %v", err)
		}
		if got := attempts.Load(); got != 1 {
			t.Fatalf("expected 1 attempt for HTTP 401, got %d", got)
		}
	})

	t.Run("empty catalog", func(t *testing.T) {
		var attempts atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			attempts.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}`))
		}))
		defer server.Close()

		_, err := checkMCP(t.Context(), server.URL, "token")
		if err == nil {
			t.Fatal("expected error for empty catalog")
		}
		if got := attempts.Load(); got != 1 {
			t.Fatalf("expected 1 attempt for empty catalog, got %d", got)
		}
	})

	t.Run("unsupported scheme", func(t *testing.T) {
		_, err := checkMCP(t.Context(), "ftp://127.0.0.1/mcp", "token")
		if err == nil {
			t.Fatal("expected error for unsupported scheme")
		}
	})
}

func TestCheckMCPRespectsContextCancellation(t *testing.T) {
	withFastCheckMCPTimers(t, 200*time.Millisecond, 200*time.Millisecond)
	ctx, cancel := context.WithCancel(t.Context())
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		cancel()
		if hj, ok := w.(http.Hijacker); ok {
			if conn, _, err := hj.Hijack(); err == nil {
				_ = conn.Close()
				return
			}
		}
	}))
	defer server.Close()

	_, err := checkMCP(ctx, server.URL, "token")
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
	if got := attempts.Load(); got != 1 {
		t.Fatalf("expected 1 attempt when cancelled, got %d", got)
	}
}
