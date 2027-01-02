package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/config"
	"github.com/migueel15/dory/internal/connectors"
	"github.com/migueel15/dory/internal/devices"
	"github.com/migueel15/dory/internal/mcp/toolindex"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

var deferredCore = []string{
	"ask_user", "ask_user_async", "create_issue", "ensure_thread_task", "get_task", "get_thread",
	"link_pull", "list_models", "list_services", "list_threads", "plan_edit", "plan_read", "plan_write",
	"recall", "remember", "request_secret", "save_task", "search", "start_service",
	"stop_service", "subagent_spawn", "thread_create", "thread_send",
}

func TestDeferredExposureListsCoreAndMeta(t *testing.T) {
	cat := buildCatalog(&Deps{}, false, true)
	for mode, core := range map[toolindex.Mode][]string{
		toolindex.ModeCode: deferredCore,
		// A chat thread hides the task, plan, pull and service groups, so only
		// the 12 core tools of the groups it exposes stay loaded.
		toolindex.ModeChat: {"ask_user", "ask_user_async", "get_thread", "list_models", "list_threads", "recall", "remember", "request_secret", "search", "subagent_spawn", "thread_create", "thread_send"},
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

func TestGetThreadPagingSchema(t *testing.T) {
	cat := buildCatalog(&Deps{}, false, true)
	for _, mode := range []toolindex.Mode{toolindex.ModeChat, toolindex.ModeCode, toolindex.ModeCaptain} {
		for _, server := range []*sdk.Server{cat.fullServer(mode), cat.deferredServer(mode)} {
			tool := toolsOf(t, server)["get_thread"]
			if tool == nil || !strings.Contains(tool.Description, "next_offset") {
				t.Fatalf("%s: get_thread lacks paging instructions", mode)
			}
			raw, err := json.Marshal(tool.InputSchema)
			if err != nil {
				t.Fatal(err)
			}
			for _, name := range []string{"thread_id", "messages", "message_id", "offset", "before_id"} {
				if !strings.Contains(string(raw), `"`+name+`"`) {
					t.Errorf("%s: get_thread lacks %s: %s", mode, name, raw)
				}
			}
		}
	}
}

func TestCoreAndExtraDisjointAndAlwaysLoadMeta(t *testing.T) {
	cat := buildCatalog(&Deps{}, false, true)
	for _, mode := range []toolindex.Mode{toolindex.ModeCode, toolindex.ModeChat} {
		core := toolsOf(t, cat.coreServer(mode))
		extra := toolsOf(t, cat.extraServer(mode))
		full := toolsOf(t, cat.fullServer(mode))
		if mode == toolindex.ModeCode && len(core) != 23 {
			t.Fatalf("code core tools = %d, want 23", len(core))
		}
		if mode == toolindex.ModeChat && len(core) != 12 {
			t.Fatalf("chat core tools = %d, want 12", len(core))
		}
		if len(core)+len(extra) != len(full) {
			t.Fatalf("%s core (%d) + extra (%d) != full (%d)", mode, len(core), len(extra), len(full))
		}
		for name, tool := range core {
			if extra[name] != nil {
				t.Errorf("%s: tool %s appears in both core and extra", mode, name)
			}
			if tool.Meta["anthropic/alwaysLoad"] != true || tool.Meta["antigravity/alwaysLoad"] != true {
				t.Errorf("%s: core tool %s missing alwaysLoad meta: %+v", mode, name, tool.Meta)
			}
		}
		for name, tool := range extra {
			if tool.Meta != nil && (tool.Meta["anthropic/alwaysLoad"] == true || tool.Meta["antigravity/alwaysLoad"] == true) {
				t.Errorf("%s: extra tool %s must not set alwaysLoad meta: %+v", mode, name, tool.Meta)
			}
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

func TestToolSearchReturnsGroupGuidance(t *testing.T) {
	h := newTestHandler(t, &Deps{Devices: devices.NewManager(), AgentsUseDevices: func() bool { return true }})
	cases := []struct {
		query string
		wants []string
	}{
		{"select:browser_open", []string{"target: auto", "hidden=true", "1920x1080", "Desktop and node profiles are separate", "browser_show refuses internal pages"}},
		{"select:artifact_read", []string{"For PDF artifacts", `p. N`, "artifact_edit", "Sin título"}},
		{"select:html_preview,render_html", []string{"html_preview", "render_html", "--chart-1..6", "no page background"}},
		{"select:show_image", []string{"show_image(path, title)", "file://", "generate_image"}},
		{"select:device_list", []string{"adb input", "device_ui", "falling back to adb"}},
		{"select:dory_screenshot", []string{"Never capture other windows", "private material"}},
		{"select:start_service", []string{"instead of backgrounding", "stop_service"}},
		{"select:subagent_spawn,thread_create", []string{"subagent_spawn", "A child thread never delegates", "thread_send"}},
	}
	for _, tc := range cases {
		text, isErr := callMCP(t, h, "/mcp?tools=deferred", "tool_search", map[string]any{"query": tc.query})
		if isErr {
			t.Fatalf("tool_search %q failed: %s", tc.query, text)
		}
		var res toolSearchResult
		if err := json.Unmarshal([]byte(text), &res); err != nil {
			t.Fatal(err)
		}
		if len(res.Tools) == 0 || res.Guidance == "" {
			t.Fatalf("tool_search %q returned no tools or guidance: %s", tc.query, text)
		}
		for _, want := range tc.wants {
			if !strings.Contains(res.Guidance, want) {
				t.Errorf("tool_search %q guidance lacks %q:\n%s", tc.query, want, res.Guidance)
			}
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
	wantTotal := len(entriesOf(cat.fullServer(toolindex.ModeCode)))
	if stats.Total != wantTotal || stats.Core != len(deferredCore) {
		t.Fatalf("stats = %+v, want total %d and core %d", stats, wantTotal, len(deferredCore))
	}
	if stats.FullTokens == 0 || stats.DeferredTokens == 0 || stats.DeferredTokens >= stats.FullTokens {
		t.Fatalf("stats tokens = %+v", stats)
	}
}

// fakeConnectorGateway exposes a fixed tool list for one connector scope.
type fakeConnectorGateway struct {
	scope  connectors.Scope
	tools  []connectors.Tool
	callFn func(context.Context, string, string, json.RawMessage) (*sdk.CallToolResult, error)
}

func (f *fakeConnectorGateway) Tools(_ context.Context, scope connectors.Scope) ([]connectors.Tool, error) {
	if f.scope != "" && scope != f.scope {
		return nil, nil
	}
	return f.tools, nil
}

func (f *fakeConnectorGateway) Call(ctx context.Context, connectorID, name string, args json.RawMessage) (*sdk.CallToolResult, error) {
	if f.callFn != nil {
		return f.callFn(ctx, connectorID, name, args)
	}
	return nil, nil
}

func (f *fakeConnectorGateway) ReadResource(context.Context, string, string) (*connectors.UIResource, error) {
	return nil, connectors.ErrNotFound
}

func (f *fakeConnectorGateway) Test(context.Context, string) ([]connectors.Tool, error) {
	return f.tools, nil
}

func (f *fakeConnectorGateway) Status(context.Context) []connectors.ConnectorStatus { return nil }
func (f *fakeConnectorGateway) Invalidate(string)                                   {}
func (f *fakeConnectorGateway) InvalidateAll()                                      {}
func (f *fakeConnectorGateway) CatalogVersion() uint64                              { return 1 }

func fakeConnectorTools(n int) []connectors.Tool {
	tools := make([]connectors.Tool, 0, n)
	for i := range n {
		tools = append(tools, connectors.Tool{
			Connector:   "fake",
			Name:        "fake__tool_" + string(rune('a'+i)),
			Description: "fake connector tool for token accounting",
			InputSchema: json.RawMessage(`{"type":"object","properties":{"text":{"type":"string"}}}`),
		})
	}
	return tools
}

func TestStatsCountConnectorTokens(t *testing.T) {
	const count = 5
	base := Stats(&Deps{}, toolindex.ModeCode)
	gw := &fakeConnectorGateway{scope: connectors.ScopeCode, tools: fakeConnectorTools(count)}
	stats := Stats(&Deps{Connectors: gw}, toolindex.ModeCode)

	if stats.Total != base.Total+count {
		t.Fatalf("total = %d, want %d", stats.Total, base.Total+count)
	}
	if stats.Native.Total != base.Total || stats.Native.FullTokens != base.FullTokens {
		t.Fatalf("native breakdown changed: %+v, base=%+v", stats.Native, base)
	}
	if stats.Connectors.Total != count || stats.Connectors.FullTokens == 0 {
		t.Fatalf("connectors breakdown = %+v", stats.Connectors)
	}
	if stats.Connectors.DeferredTokens != 0 || stats.Connectors.DeferredBytes != 0 {
		t.Fatalf("deferred exposure must not count connector tools as listed: %+v", stats.Connectors)
	}
	if stats.FullTokens <= base.FullTokens {
		t.Fatalf("connector tokens missing from full exposure: %+v, base=%+v", stats, base)
	}
	if stats.DeferredTokens != base.DeferredTokens {
		t.Fatalf("deferred tokens changed by connectors: %d, want %d", stats.DeferredTokens, base.DeferredTokens)
	}
	if stats.DeferredTokens >= stats.FullTokens {
		t.Fatalf("deferred exposure not smaller than full: %+v", stats)
	}

	// A chat thread does not see code-only connector tools.
	chat := Stats(&Deps{Connectors: gw}, toolindex.ModeChat)
	if chat.Connectors.Total != 0 || chat.Connectors.FullTokens != 0 {
		t.Fatalf("code connector leaked into chat stats: %+v", chat.Connectors)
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

func TestDeferredConnectorSourcesSearchAndCall(t *testing.T) {
	tools := []connectors.Tool{
		{
			Connector:   "conn-linear",
			Name:        "linear__search_issues",
			Description: "Search issues in the Linear tracker",
			InputSchema: json.RawMessage(`{"type":"object","properties":{"query":{"type":"string"}}}`),
		},
		{
			Connector:   "conn-linear",
			Name:        "linear__create_issue",
			Description: "Create a new issue in Linear",
			InputSchema: json.RawMessage(`{"type":"object"}`),
		},
	}
	var gotConnector, gotName string
	var gotArgs json.RawMessage
	gw := &fakeConnectorGateway{
		scope: connectors.ScopeCode,
		tools: tools,
		callFn: func(_ context.Context, connectorID, name string, args json.RawMessage) (*sdk.CallToolResult, error) {
			gotConnector, gotName, gotArgs = connectorID, name, args
			return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: "connector-ok"}}}, nil
		},
	}
	resolver := func(_ context.Context, thread string) connectors.Scope {
		if thread == "chat-thread" {
			return connectors.ScopeChat
		}
		return connectors.ScopeCode
	}
	handler := auth.Middleware(nil, config.Config{}, testAgentSecret)(Handler(&Deps{
		Connectors: gw, ConnectorScopes: resolver,
	}))

	// tools/list exposes only core tools and the meta tools, never connectors.
	raw := mcpRequestQuery(t, handler, "code-thread", "tools=deferred", "tools/list", map[string]any{})
	var listed struct {
		Tools []struct {
			Name        string `json:"name"`
			Description string `json:"description"`
		} `json:"tools"`
	}
	if err := json.Unmarshal(raw, &listed); err != nil {
		t.Fatal(err)
	}
	names := make([]string, 0, len(listed.Tools))
	searchDescription := ""
	for _, tool := range listed.Tools {
		names = append(names, tool.Name)
		if tool.Name == "tool_search" {
			searchDescription = tool.Description
		}
	}
	want := append(append([]string{}, deferredCore...), "tool_call", "tool_search")
	slices.Sort(want)
	slices.Sort(names)
	if !slices.Equal(names, want) {
		t.Fatalf("deferred tools:\n got %v\nwant %v", names, want)
	}
	if !strings.Contains(searchDescription, "linear (2 tools)") {
		t.Fatalf("tool_search description does not list connector group: %s", searchDescription)
	}

	// A chat thread does not index the code-only connector tools.
	chatText, isErr := callToolQuery(t, handler, "chat-thread", "tools=deferred", "tool_call", map[string]any{
		"name": "linear__search_issues", "arguments": map[string]any{"query": "bug"},
	})
	if !isErr || !strings.Contains(chatText, "not available in this thread") {
		t.Fatalf("chat connector tool_call = %q isError=%v", chatText, isErr)
	}

	// tool_search finds connector tools by words, description and select.
	text, isErr := callToolQuery(t, handler, "code-thread", "tools=deferred", "tool_search", map[string]any{"query": "linear issues"})
	if isErr {
		t.Fatalf("tool_search failed: %s", text)
	}
	var search toolSearchResult
	if err := json.Unmarshal([]byte(text), &search); err != nil {
		t.Fatal(err)
	}
	if len(search.Tools) == 0 || search.Tools[0].Name != "linear__search_issues" || search.Tools[0].Group != "linear" {
		t.Fatalf("lexical search result = %+v", search.Tools)
	}
	if len(search.Tools[0].InputSchema) == 0 || !json.Valid(search.Tools[0].InputSchema) {
		t.Fatalf("connector schema = %s", search.Tools[0].InputSchema)
	}

	text, isErr = callToolQuery(t, handler, "code-thread", "tools=deferred", "tool_search", map[string]any{"query": "select:linear__create_issue"})
	if isErr {
		t.Fatalf("tool_search select failed: %s", text)
	}
	search = toolSearchResult{}
	if err := json.Unmarshal([]byte(text), &search); err != nil {
		t.Fatal(err)
	}
	if len(search.Tools) != 1 || search.Tools[0].Name != "linear__create_issue" {
		t.Fatalf("select result = %+v", search.Tools)
	}

	// tool_call dispatches to the gateway and forwards the arguments.
	text, isErr = callToolQuery(t, handler, "code-thread", "tools=deferred", "tool_call", map[string]any{
		"name": "linear__search_issues", "arguments": map[string]any{"query": "bug"},
	})
	if isErr || text != "connector-ok" {
		t.Fatalf("connector tool_call = %q isError=%v", text, isErr)
	}
	if gotConnector != "conn-linear" || gotName != "linear__search_issues" || !strings.Contains(string(gotArgs), `"bug"`) {
		t.Fatalf("gateway call = connector %q name %q args %s", gotConnector, gotName, gotArgs)
	}

	// Gateway errors propagate as tool errors.
	gw.callFn = func(context.Context, string, string, json.RawMessage) (*sdk.CallToolResult, error) {
		return nil, errors.New("upstream is down")
	}
	text, isErr = callToolQuery(t, handler, "code-thread", "tools=deferred", "tool_call", map[string]any{
		"name": "linear__search_issues", "arguments": map[string]any{"query": "bug"},
	})
	if !isErr || !strings.Contains(text, "upstream is down") {
		t.Fatalf("connector error = %q isError=%v", text, isErr)
	}

	// A read-only credential can search but not run the connector tool.
	readOnly := newTestHandler(t, &Deps{Connectors: gw, ConnectorScopes: resolver})
	text, isErr = callMCP(t, readOnly, "/mcp?tools=deferred", "tool_call", map[string]any{
		"name": "linear__search_issues", "arguments": map[string]any{"query": "bug"},
	})
	if !isErr || text != "forbidden: the write scope is required" {
		t.Fatalf("read-only connector call = %q isError=%v", text, isErr)
	}
}
