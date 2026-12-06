package mcp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/config"
	"github.com/migueel15/dory/internal/mcp/toolindex"
)

var deferredCore = []string{
	"ask_user", "create_issue", "ensure_thread_task", "get_task", "plan_edit",
	"plan_read", "plan_write", "recall", "remember", "request_secret", "save_task", "search",
}

func TestDeferredExposureListsCoreAndMeta(t *testing.T) {
	cat := buildCatalog(&Deps{}, false, true)
	for mode, core := range map[toolindex.Mode][]string{
		toolindex.ModeCode: deferredCore,
		// A chat thread hides the task, plan and pull groups, so only the core
		// tools of the groups it exposes stay loaded.
		toolindex.ModeChat: {"ask_user", "recall", "remember", "request_secret", "search"},
	} {
		want := append(append([]string{}, core...), "tool_call", "tool_search")
		slices.Sort(want)
		got := make([]string, 0)
		for name := range toolsOf(t, cat.deferredServer(mode)) {
			got = append(got, name)
		}
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Fatalf("%s deferred tools:\n got %v\nwant %v", mode, got, want)
		}
	}
}

func TestScopeCodeToolsHiddenInChat(t *testing.T) {
	cat := buildCatalog(&Deps{}, false, true)
	codes := []string{"terminal_open", "terminal_list", "terminal_run", "start_service", "list_services", "stop_service"}

	fullChat := toolsOf(t, cat.fullServer(toolindex.ModeChat))
	fullCode := toolsOf(t, cat.fullServer(toolindex.ModeCode))
	for _, name := range codes {
		if fullChat[name] != nil {
			t.Errorf("%s must be hidden from the full chat exposure", name)
		}
		if fullCode[name] == nil {
			t.Errorf("%s must be visible in the full code exposure", name)
		}
	}

	filter := toolindex.Filter{Mode: toolindex.ModeChat}
	for _, name := range codes {
		if _, ok := cat.index.Lookup(name, filter); ok {
			t.Errorf("%s must not be visible to tool_search in chat mode", name)
		}
	}

	h := newTestHandler(t, &Deps{})
	text, isErr := callMCP(t, h, "/mcp?tools=deferred&mode=chat", "tool_call", map[string]any{"name": "terminal_open", "arguments": map[string]any{}})
	want := "not_found: tool terminal_open is not available in this thread"
	if !isErr || text != want {
		t.Fatalf("tool_call terminal_open in chat = %v %q, want %q", isErr, text, want)
	}
}

func TestToolSearchReturnsSchemasAndSelect(t *testing.T) {
	h := newTestHandler(t, &Deps{})
	text, isErr := callMCP(t, h, "/mcp?tools=deferred", "tool_search", map[string]any{"query": "select:get_task,list_environments"})
	if isErr {
		t.Fatalf("tool_search failed: %s", text)
	}
	var res toolSearchResult
	if err := json.Unmarshal([]byte(text), &res); err != nil {
		t.Fatal(err)
	}
	if len(res.Tools) != 2 || res.Tools[0].Name != "get_task" || res.Tools[1].Name != "list_environments" {
		t.Fatalf("tools = %+v", res.Tools)
	}
	for _, tool := range res.Tools {
		if len(tool.InputSchema) == 0 || !json.Valid(tool.InputSchema) {
			t.Errorf("%s has no valid input schema: %s", tool.Name, tool.InputSchema)
		}
		if tool.Group == "" || tool.Description == "" {
			t.Errorf("%s lacks group or description: %+v", tool.Name, tool)
		}
	}
}

func TestToolCallRunsNonCoreAndEnforcesScope(t *testing.T) {
	h := newTestHandler(t, &Deps{})
	text, isErr := callMCP(t, h, "/mcp?tools=deferred", "tool_call", map[string]any{"name": "list_environments", "arguments": map[string]any{}})
	if isErr {
		t.Fatalf("tool_call list_environments failed: %s", text)
	}
	if !strings.Contains(text, `"this_node":true`) {
		t.Fatalf("unexpected list_environments result: %s", text)
	}

	text, isErr = callMCP(t, h, "/mcp?tools=deferred", "tool_call", map[string]any{"name": "set_task_state", "arguments": map[string]any{"id": "t1", "state": "done"}})
	if !isErr || text != "forbidden: the write scope is required" {
		t.Fatalf("write tool with read scope = %v %q", isErr, text)
	}
}

func TestDeferredTokenReduction(t *testing.T) {
	cat := buildCatalog(&Deps{}, false, true)
	full := toolindex.EstimateTokens(entriesOf(cat.fullServer(toolindex.ModeCode)))
	deferred := toolindex.EstimateTokens(entriesOf(cat.deferredServer(toolindex.ModeCode)))
	if full == 0 {
		t.Fatal("full exposure has no tokens")
	}
	reduction := 100 * (1 - float64(deferred)/float64(full))
	if reduction < 75 {
		t.Fatalf("deferred exposure reduces only %.1f%% of tokens (full %d, deferred %d)", reduction, full, deferred)
	}

	stats := Stats(&Deps{}, toolindex.ModeCode)
	if stats.Total != len(cat.ts.defs) || stats.Core != len(deferredCore) {
		t.Fatalf("stats = %+v, want total %d and core %d", stats, len(cat.ts.defs), len(deferredCore))
	}
	if stats.FullTokens == 0 || stats.DeferredTokens == 0 || stats.DeferredTokens >= stats.FullTokens {
		t.Fatalf("stats tokens = %+v", stats)
	}
}

// readOnlyStore authenticates any token as a user with the read scope, enough
// to exercise the scope checks of tool_call without a database.
type readOnlyStore struct{ auth.Store }

func (readOnlyStore) FindToken(context.Context, string) (auth.Token, error) {
	return auth.Token{UserID: "reader", Permissions: []string{"read"}}, nil
}

func (readOnlyStore) GetUser(_ context.Context, id string) (auth.User, error) {
	return auth.User{ID: id, Username: "reader"}, nil
}

func newTestHandler(t *testing.T, deps *Deps) http.Handler {
	t.Helper()
	return auth.Middleware(readOnlyStore{}, config.Config{}, "secret")(Handler(deps))
}

func callMCP(t *testing.T, h http.Handler, target, tool string, args any) (string, bool) {
	t.Helper()
	body, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": tool, "arguments": args},
	})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, target, strings.NewReader(string(body)))
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer read-only")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	var reply struct {
		Result struct {
			Content []struct{ Text string }
			IsError bool
		}
	}
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &reply) != nil || len(reply.Result.Content) != 1 {
		t.Fatalf("MCP response %d: %s", rec.Code, rec.Body)
	}
	return reply.Result.Content[0].Text, reply.Result.IsError
}
