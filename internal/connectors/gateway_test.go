package connectors

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
	"golang.org/x/oauth2"
)

// fakeAuthorizer hands out a token and can force a refresh.
type fakeAuthorizer struct {
	mu        sync.Mutex
	access    string
	refreshTo string
	err       error
	refreshes int
}

func (a *fakeAuthorizer) Begin(context.Context, string, string) (string, error) {
	return "", nil
}
func (a *fakeAuthorizer) Complete(context.Context, string, string) (string, error) {
	return "", nil
}
func (a *fakeAuthorizer) Disconnect(context.Context, string) error { return nil }
func (a *fakeAuthorizer) Token(context.Context, string) (*oauth2.Token, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.err != nil {
		return nil, a.err
	}
	return &oauth2.Token{AccessToken: a.access, TokenType: "Bearer", Expiry: time.Now().Add(time.Hour)}, nil
}
func (a *fakeAuthorizer) RefreshToken(context.Context, string) (*oauth2.Token, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.refreshes++
	if a.refreshTo != "" {
		a.access = a.refreshTo
	}
	if a.err != nil {
		return nil, a.err
	}
	return &oauth2.Token{AccessToken: a.access, TokenType: "Bearer", Expiry: time.Now().Add(time.Hour)}, nil
}

// fakeUpstream is a streamable MCP server that requires a bearer token.
type fakeUpstream struct {
	posts atomic.Int64
	srv   *httptest.Server
	token string
}

func newFakeUpstream(t *testing.T, toolName string, wantToken string) *fakeUpstream {
	t.Helper()
	u := &fakeUpstream{token: wantToken}
	server := sdk.NewServer(&sdk.Implementation{Name: "upstream", Version: "1.0.0"}, nil)
	sdk.AddTool(server, &sdk.Tool{
		Name:        toolName,
		Description: "echoes the text",
		InputSchema: map[string]any{"type": "object", "properties": map[string]any{"text": map[string]any{"type": "string"}}},
	}, func(_ context.Context, _ *sdk.CallToolRequest, in struct {
		Text string `json:"text"`
	}) (*sdk.CallToolResult, any, error) {
		return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: "echo:" + in.Text}}}, nil, nil
	})
	mcpHandler := sdk.NewStreamableHTTPHandler(func(*http.Request) *sdk.Server { return server },
		&sdk.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	u.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			u.posts.Add(1)
		}
		if u.token != "" && r.Header.Get("Authorization") != "Bearer "+u.token {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		mcpHandler.ServeHTTP(w, r)
	}))
	t.Cleanup(u.srv.Close)
	return u
}

func saveConnector(t *testing.T, cat *SQLCatalog, slug string, scope Scope, url string) Connector {
	t.Helper()
	conn, err := cat.Save(t.Context(), Connector{
		Slug: slug, Name: slug, URL: url, Scope: scope, Enabled: true, Auth: AuthOAuth,
	})
	if err != nil {
		t.Fatal(err)
	}
	return conn
}

func toolNames(tools []Tool) []string {
	out := make([]string, len(tools))
	for i, tool := range tools {
		out[i] = tool.Name
	}
	return out
}

func hasTool(tools []Tool, name string) bool {
	for _, tool := range tools {
		if tool.Name == name {
			return true
		}
	}
	return false
}

func TestGatewayNamespacesAndFiltersByScope(t *testing.T) {
	up := newFakeUpstream(t, "echo", "good")
	cat := newTestCatalog(t)
	authorizer := &fakeAuthorizer{access: "good"}
	gw := NewGateway(cat, authorizer, "local")
	saveConnector(t, cat, "chat", ScopeChat, up.srv.URL)
	saveConnector(t, cat, "code", ScopeCode, up.srv.URL)
	saveConnector(t, cat, "both", ScopeBoth, up.srv.URL)

	chat, err := gw.Tools(t.Context(), ScopeChat)
	if err != nil {
		t.Fatal(err)
	}
	if !hasTool(chat, "chat__echo") || !hasTool(chat, "both__echo") {
		t.Fatalf("chat tools = %v", toolNames(chat))
	}
	if hasTool(chat, "code__echo") {
		t.Fatalf("chat must not see code connectors: %v", toolNames(chat))
	}

	code, err := gw.Tools(t.Context(), ScopeCode)
	if err != nil {
		t.Fatal(err)
	}
	if !hasTool(code, "code__echo") || !hasTool(code, "both__echo") || hasTool(code, "chat__echo") {
		t.Fatalf("code tools = %v", toolNames(code))
	}
}

func TestGatewayCallAndToolListCache(t *testing.T) {
	up := newFakeUpstream(t, "echo", "good")
	cat := newTestCatalog(t)
	gw := NewGateway(cat, &fakeAuthorizer{access: "good"}, "local")
	conn := saveConnector(t, cat, "demo", ScopeBoth, up.srv.URL)

	chat, err := gw.Tools(t.Context(), ScopeChat)
	if err != nil {
		t.Fatal(err)
	}
	if len(chat) != 1 || chat[0].Name != "demo__echo" || chat[0].Connector != conn.ID {
		t.Fatalf("tools = %+v", chat)
	}
	if string(chat[0].InputSchema) == "" || !strings.Contains(string(chat[0].InputSchema), "text") {
		t.Fatalf("schema lost: %s", chat[0].InputSchema)
	}

	res, err := gw.Call(t.Context(), conn.ID, "echo", json.RawMessage(`{"text":"hi"}`))
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Content) != 1 || res.Content[0].(*sdk.TextContent).Text != "echo:hi" {
		t.Fatalf("call result = %+v", res)
	}

	res, err = gw.Call(t.Context(), conn.ID, "demo__echo", json.RawMessage(`{"text":"again"}`))
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Content) != 1 || res.Content[0].(*sdk.TextContent).Text != "echo:again" {
		t.Fatalf("namespaced call result = %+v", res)
	}

	list := func() {
		t.Helper()
		tools, err := gw.Tools(t.Context(), ScopeBoth)
		if err != nil || len(tools) != 1 || tools[0].Name != "demo__echo" {
			t.Fatalf("tools = %+v, err = %v", tools, err)
		}
	}
	before := up.posts.Load()
	list()
	if up.posts.Load() != before {
		t.Fatal("cache hit contacted upstream")
	}
	gw.Invalidate(conn.ID)
	list()
	if up.posts.Load() == before {
		t.Fatal("invalidation did not reload tools")
	}
}

func TestGatewayRefreshesTokenAfter401(t *testing.T) {
	up := newFakeUpstream(t, "echo", "good")
	cat := newTestCatalog(t)
	authorizer := &fakeAuthorizer{access: "stale", refreshTo: "good"}
	gw := NewGateway(cat, authorizer, "local")
	conn := saveConnector(t, cat, "demo", ScopeBoth, up.srv.URL)

	tools, err := gw.Tools(t.Context(), ScopeBoth)
	if err != nil {
		t.Fatalf("Tools after 401: %v", err)
	}
	if !hasTool(tools, "demo__echo") {
		t.Fatalf("tools = %v", toolNames(tools))
	}
	res, err := gw.Call(t.Context(), conn.ID, "echo", json.RawMessage(`{"text":"ok"}`))
	if err != nil {
		t.Fatalf("Call after 401: %v", err)
	}
	if res.Content[0].(*sdk.TextContent).Text != "echo:ok" {
		t.Fatalf("result = %+v", res)
	}
	authorizer.mu.Lock()
	refreshes := authorizer.refreshes
	authorizer.mu.Unlock()
	if refreshes == 0 {
		t.Fatal("the gateway did not refresh the token after a 401")
	}
}

type fakeForwarder struct {
	mu        sync.Mutex
	tools     []Tool
	forwarded []string
	called    string
	result    *sdk.CallToolResult
}

func (f *fakeForwarder) Tools(_ context.Context, node, connectorID string) ([]Tool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.forwarded = append(f.forwarded, node+":"+connectorID)
	return f.tools, nil
}

func (f *fakeForwarder) Call(_ context.Context, node, connectorID, tool string, args json.RawMessage) (*sdk.CallToolResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.called = node + ":" + connectorID + ":" + tool + ":" + string(args)
	return f.result, nil
}

func TestGatewayForwardsToOwnerNode(t *testing.T) {
	cat := newTestCatalog(t)
	fwd := &fakeForwarder{
		tools:  []Tool{{Connector: "remote", Name: "remote__search", Description: "from peer"}},
		result: &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: "peer result"}}},
	}
	gw := NewGateway(cat, &fakeAuthorizer{access: "good"}, "local", WithPeerForwarder(fwd))
	conn := saveConnector(t, cat, "remote", ScopeBoth, "https://unreachable.invalid/mcp")
	conn.OwnerNode = "peer-1"
	if _, err := cat.Save(t.Context(), conn); err != nil {
		t.Fatal(err)
	}

	tools, err := gw.Tools(t.Context(), ScopeBoth)
	if err != nil {
		t.Fatal(err)
	}
	if len(tools) != 1 || tools[0].Name != "remote__search" {
		t.Fatalf("tools = %+v", tools)
	}
	if len(fwd.forwarded) != 1 || fwd.forwarded[0] != "peer-1:"+conn.ID {
		t.Fatalf("forwarded = %v", fwd.forwarded)
	}

	res, err := gw.Call(t.Context(), conn.ID, "search", json.RawMessage(`{"q":"x"}`))
	if err != nil {
		t.Fatal(err)
	}
	if res.Content[0].(*sdk.TextContent).Text != "peer result" {
		t.Fatalf("result = %+v", res)
	}
	if fwd.called != "peer-1:"+conn.ID+`:search:{"q":"x"}` {
		t.Fatalf("forwarded call = %q", fwd.called)
	}
}

func TestGatewayStatusAndFailureIsolation(t *testing.T) {
	good := newFakeUpstream(t, "echo", "good")
	dead := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "boom", http.StatusInternalServerError)
	}))
	t.Cleanup(dead.Close)

	cat := newTestCatalog(t)
	gw := NewGateway(cat, &fakeAuthorizer{access: "good"}, "local")
	okConn := saveConnector(t, cat, "good", ScopeBoth, good.srv.URL)
	badConn := saveConnector(t, cat, "bad", ScopeBoth, dead.URL)
	offConn := saveConnector(t, cat, "off", ScopeBoth, good.srv.URL)
	if err := cat.SetEnabled(t.Context(), offConn.ID, false); err != nil {
		t.Fatal(err)
	}

	tools, err := gw.Tools(t.Context(), ScopeBoth)
	if err != nil {
		t.Fatal(err)
	}
	if !hasTool(tools, "good__echo") {
		t.Fatalf("a failing connector broke the others: %v", toolNames(tools))
	}
	if hasTool(tools, "bad__echo") || hasTool(tools, "off__echo") {
		t.Fatalf("unexpected tools: %v", toolNames(tools))
	}

	status := map[string]ConnectorStatus{}
	for _, st := range gw.Status(t.Context()) {
		status[st.ConnectorID] = st
	}
	if status[okConn.ID].Status != StatusConnected {
		t.Fatalf("good status = %+v", status[okConn.ID])
	}
	if status[badConn.ID].Status != StatusError || status[badConn.ID].LastError == "" {
		t.Fatalf("bad status = %+v", status[badConn.ID])
	}
	if status[offConn.ID].Status != StatusDisabled {
		t.Fatalf("off status = %+v", status[offConn.ID])
	}
}

func TestGatewayTestInvalidatesCache(t *testing.T) {
	up := newFakeUpstream(t, "echo", "good")
	cat := newTestCatalog(t)
	gw := NewGateway(cat, &fakeAuthorizer{access: "good"}, "local")
	conn := saveConnector(t, cat, "demo", ScopeBoth, up.srv.URL)

	tools, err := gw.Test(t.Context(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(tools) != 1 || tools[0].Name != "demo__echo" {
		t.Fatalf("tools = %+v", tools)
	}
	status := gw.Status(t.Context())
	if len(status) != 1 || status[0].Status != StatusConnected || status[0].Tools != 1 {
		t.Fatalf("status = %+v", status)
	}
	version := gw.CatalogVersion()
	gw.InvalidateAll()
	if gw.CatalogVersion() == version {
		t.Fatal("the catalog version did not change on InvalidateAll")
	}
}

func newTestVault(t *testing.T) Vault {
	t.Helper()
	v, err := NewVault(openTestDB(t), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return v
}

// Keep a cloud hostname for the routing decision. Only the test transport
// maps it to the local HTTP server, including its matching Host header.
type cloudTransport struct{ server *httptest.Server }

func (tr cloudTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.Host != "cloud.example" {
		return nil, ErrInvalid
	}
	target, err := url.Parse(tr.server.URL)
	if err != nil {
		return nil, err
	}
	local := req.Clone(req.Context())
	local.URL.Host = target.Host
	local.Host = target.Host
	return tr.server.Client().Transport.RoundTrip(local)
}

func TestGatewayPrefersLocalCredentialsOverOwnerNode(t *testing.T) {
	up := newFakeUpstream(t, "echo", "local-token")
	cat := newTestCatalog(t)
	vault := newTestVault(t)
	fwd := &fakeForwarder{
		tools:  []Tool{{Connector: "remote", Name: "remote__peer_only"}},
		result: &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: "peer result"}}},
	}
	gw := NewGateway(cat, &fakeAuthorizer{access: "local-token"}, "local", WithVault(vault), WithPeerForwarder(fwd), WithGatewayClient(&http.Client{Transport: cloudTransport{up.srv}}))
	conn := saveConnector(t, cat, "remote", ScopeBoth, "http://cloud.example/mcp")
	conn.OwnerNode = "peer-1"
	if _, err := cat.Save(t.Context(), conn); err != nil {
		t.Fatal(err)
	}
	if err := vault.Put(t.Context(), conn.ID, Credential{AccessToken: "local-token"}); err != nil {
		t.Fatal(err)
	}

	tools, err := gw.Tools(t.Context(), ScopeBoth)
	if err != nil {
		t.Fatal(err)
	}
	if !hasTool(tools, "remote__echo") {
		t.Fatalf("expected local upstream tool, got %v", toolNames(tools))
	}
	if len(fwd.forwarded) != 0 {
		t.Fatalf("expected no peer forwarding when local credentials exist, got %v", fwd.forwarded)
	}
}

func TestGatewayLocalFailureDoesNotFallbackToPeer(t *testing.T) {
	up := newFakeUpstream(t, "echo", "expected-token")
	cat := newTestCatalog(t)
	vault := newTestVault(t)
	fwd := &fakeForwarder{
		tools:  []Tool{{Connector: "remote", Name: "remote__peer_only"}},
		result: &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: "peer result"}}},
	}
	// Local vault has a token, but the authorizer fails with ErrNeedsAuth:
	// must NOT silently fall back to peer-1.
	gw := NewGateway(cat, &fakeAuthorizer{err: ErrNeedsAuth}, "local", WithVault(vault), WithPeerForwarder(fwd), WithGatewayClient(&http.Client{Transport: cloudTransport{up.srv}}))
	conn := saveConnector(t, cat, "remote", ScopeBoth, "http://cloud.example/mcp")
	conn.OwnerNode = "peer-1"
	if _, err := cat.Save(t.Context(), conn); err != nil {
		t.Fatal(err)
	}
	if err := vault.Put(t.Context(), conn.ID, Credential{AccessToken: "expired-token"}); err != nil {
		t.Fatal(err)
	}

	if _, err := gw.Call(t.Context(), conn.ID, "echo", nil); err == nil {
		t.Fatal("expected local auth error, got nil")
	}
	if fwd.called != "" || len(fwd.forwarded) != 0 {
		t.Fatalf("must not fall back to peer on local failure, forwarded=%v called=%q", fwd.forwarded, fwd.called)
	}
}
