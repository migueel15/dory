package mcp

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/config"
	"github.com/migueel15/dory/internal/connectors"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

// memCatalog is an in-memory connectors.Catalog for the end-to-end test.
type memCatalog struct {
	mu    sync.Mutex
	seq   int
	items map[string]connectors.Connector
}

func newMemCatalog() *memCatalog {
	return &memCatalog{items: make(map[string]connectors.Connector)}
}

func (c *memCatalog) List(context.Context) ([]connectors.Connector, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]connectors.Connector, 0, len(c.items))
	for _, conn := range c.items {
		out = append(out, conn)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func (c *memCatalog) Get(_ context.Context, id string) (connectors.Connector, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	conn, ok := c.items[id]
	if !ok {
		return connectors.Connector{}, connectors.ErrNotFound
	}
	return conn, nil
}

func (c *memCatalog) GetBySlug(_ context.Context, slug string) (connectors.Connector, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, conn := range c.items {
		if conn.Slug == slug {
			return conn, nil
		}
	}
	return connectors.Connector{}, connectors.ErrNotFound
}

func (c *memCatalog) Save(_ context.Context, conn connectors.Connector) (connectors.Connector, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	if conn.ID == "" {
		c.seq++
		conn.ID = fmt.Sprintf("conn-%d", c.seq)
		conn.CreatedAt = now
	}
	conn.UpdatedAt = now
	c.items[conn.ID] = conn
	return conn, nil
}

func (c *memCatalog) SetEnabled(_ context.Context, id string, enabled bool) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	conn, ok := c.items[id]
	if !ok {
		return connectors.ErrNotFound
	}
	conn.Enabled = enabled
	conn.UpdatedAt = time.Now()
	c.items[id] = conn
	return nil
}

func (c *memCatalog) Archive(_ context.Context, id string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	conn, ok := c.items[id]
	if !ok {
		return connectors.ErrNotFound
	}
	conn.ArchivedAt = &now
	c.items[id] = conn
	return nil
}

// memVault is an in-memory connectors.Vault for the end-to-end test.
type memVault struct {
	mu    sync.Mutex
	items map[string]connectors.Credential
}

func newMemVault() *memVault {
	return &memVault{items: make(map[string]connectors.Credential)}
}

func (v *memVault) Put(_ context.Context, connectorID string, cred connectors.Credential) error {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.items[connectorID] = cred
	return nil
}

func (v *memVault) Get(_ context.Context, connectorID string) (connectors.Credential, bool, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	cred, ok := v.items[connectorID]
	return cred, ok, nil
}

func (v *memVault) Delete(_ context.Context, connectorID string) error {
	v.mu.Lock()
	defer v.mu.Unlock()
	delete(v.items, connectorID)
	return nil
}

func (v *memVault) HasSecret(_ context.Context, connectorID string) (bool, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	cred, ok := v.items[connectorID]
	return ok && (cred.AccessToken != "" || cred.BearerToken != "" || cred.ClientSecret != ""), nil
}

func (v *memVault) expire(connectorID string) {
	v.mu.Lock()
	defer v.mu.Unlock()
	cred := v.items[connectorID]
	cred.AccessToken = "access-1"
	cred.Expiry = time.Now().Add(-time.Hour)
	v.items[connectorID] = cred
}

// oauthServer is a minimal OAuth 2.1 server for the end-to-end test.
type oauthServer struct {
	srv       *httptest.Server
	mu        sync.Mutex
	codes     map[string]string
	refreshes int
}

func newOAuthServer(t *testing.T) *oauthServer {
	t.Helper()
	o := &oauthServer{codes: make(map[string]string)}
	mux := http.NewServeMux()
	mux.HandleFunc("/token", o.token)
	o.srv = httptest.NewServer(mux)
	t.Cleanup(o.srv.Close)
	return o
}

func (o *oauthServer) token(w http.ResponseWriter, r *http.Request) {
	_ = r.ParseForm()
	switch r.Form.Get("grant_type") {
	case "authorization_code":
		o.mu.Lock()
		challenge, ok := o.codes[r.Form.Get("code")]
		o.mu.Unlock()
		sum := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
		if !ok || base64.RawURLEncoding.EncodeToString(sum[:]) != challenge {
			http.Error(w, `{"error":"invalid_grant"}`, http.StatusBadRequest)
			return
		}
		writeJSON(w, map[string]any{
			"access_token": "access-1", "refresh_token": "refresh-1",
			"token_type": "Bearer", "expires_in": 3600,
		})
	case "refresh_token":
		if r.Form.Get("refresh_token") != "refresh-1" {
			http.Error(w, `{"error":"invalid_grant"}`, http.StatusBadRequest)
			return
		}
		o.mu.Lock()
		o.refreshes++
		o.mu.Unlock()
		writeJSON(w, map[string]any{
			"access_token": "access-2", "refresh_token": "refresh-2",
			"token_type": "Bearer", "expires_in": 3600,
		})
	default:
		http.Error(w, `{"error":"unsupported_grant_type"}`, http.StatusBadRequest)
	}
}

func (o *oauthServer) addCode(code, challenge string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.codes[code] = challenge
}

func (o *oauthServer) refreshCount() int {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.refreshes
}

// mcpUpstream is a streamable MCP server that accepts access-1 and access-2.
func newMCPUpstream(t *testing.T) *httptest.Server {
	t.Helper()
	server := sdk.NewServer(&sdk.Implementation{Name: "upstream", Version: "1.0.0"}, nil)
	sdk.AddTool(server, &sdk.Tool{
		Name:        "echo",
		Description: "echoes the text",
		InputSchema: map[string]any{"type": "object", "properties": map[string]any{"text": map[string]any{"type": "string"}}},
	}, func(_ context.Context, _ *sdk.CallToolRequest, in struct {
		Text string `json:"text"`
	}) (*sdk.CallToolResult, any, error) {
		return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: "echo:" + in.Text}}}, nil, nil
	})
	mcpHandler := sdk.NewStreamableHTTPHandler(func(*http.Request) *sdk.Server { return server },
		&sdk.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if token != "access-1" && token != "access-2" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		mcpHandler.ServeHTTP(w, r)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

// mcpRequest calls the dory MCP handler and returns the raw result.
const testAgentSecret = "e2e-secret"

func mcpRequest(t *testing.T, handler http.Handler, thread, method string, params any) json.RawMessage {
	t.Helper()
	return mcpRequestQuery(t, handler, thread, "", method, params)
}

func mcpRequestQuery(t *testing.T, handler http.Handler, thread, query, method string, params any) json.RawMessage {
	t.Helper()
	body, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err != nil {
		t.Fatal(err)
	}
	target := "/mcp"
	values := url.Values{}
	if thread != "" {
		values.Set("thread", thread)
	}
	if query != "" {
		q, err := url.ParseQuery(query)
		if err != nil {
			t.Fatal(err)
		}
		for k, vs := range q {
			for _, v := range vs {
				values.Add(k, v)
			}
		}
	}
	if encoded := values.Encode(); encoded != "" {
		target += "?" + encoded
	}
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, target, strings.NewReader(string(body)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+auth.AgentMCPToken(testAgentSecret, thread))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("%s returned %d: %s", method, rec.Code, rec.Body)
	}
	var reply struct {
		Result json.RawMessage `json:"result"`
		Error  json.RawMessage `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &reply); err != nil {
		t.Fatalf("%s reply: %v: %s", method, err, rec.Body)
	}
	if len(reply.Error) > 0 {
		t.Fatalf("%s error: %s", method, reply.Error)
	}
	return reply.Result
}

func listToolNames(t *testing.T, handler http.Handler, thread string) []string {
	t.Helper()
	return listToolNamesQuery(t, handler, thread, "")
}

func listToolNamesQuery(t *testing.T, handler http.Handler, thread, query string) []string {
	t.Helper()
	raw := mcpRequestQuery(t, handler, thread, query, "tools/list", map[string]any{})
	var result struct {
		Tools []struct {
			Name string `json:"name"`
		} `json:"tools"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		t.Fatal(err)
	}
	out := make([]string, len(result.Tools))
	for i, tool := range result.Tools {
		out[i] = tool.Name
	}
	return out
}

func callTool(t *testing.T, handler http.Handler, thread, name string, args any) (string, bool) {
	t.Helper()
	return callToolQuery(t, handler, thread, "", name, args)
}

func callToolQuery(t *testing.T, handler http.Handler, thread, query, name string, args any) (string, bool) {
	t.Helper()
	raw := mcpRequestQuery(t, handler, thread, query, "tools/call", map[string]any{"name": name, "arguments": args})
	var result struct {
		Content []struct {
			Text string `json:"text"`
		} `json:"content"`
		IsError bool `json:"isError"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Content) != 1 {
		t.Fatalf("%s: expected one content block, got %s", name, raw)
	}
	return result.Content[0].Text, result.IsError
}

func agentCaller(t *testing.T, deps *Deps, thread string) func(string, any) (string, bool) {
	t.Helper()
	handler := auth.Middleware(nil, config.Config{}, testAgentSecret)(Handler(deps))
	return func(name string, args any) (string, bool) {
		t.Helper()
		return callTool(t, handler, thread, name, args)
	}
}

func TestConnectorEndToEnd(t *testing.T) {
	o := newOAuthServer(t)
	upstream := newMCPUpstream(t)
	catalog := newMemCatalog()
	vault := newMemVault()
	authorizer := connectors.NewOAuthAuthorizer(catalog, vault, connectors.WithNodeID("local"),
		connectors.WithRedirectURI("http://127.0.0.1:45871/api/connectors/oauth/callback"))

	conn, err := catalog.Save(t.Context(), connectors.Connector{
		Slug: "calendar", Name: "Calendar", URL: upstream.URL, Scope: connectors.ScopeCode,
		Enabled: true, Auth: connectors.AuthOAuth,
		OAuth: connectors.OAuthConfig{
			ClientID:              "client",
			AuthorizationEndpoint: o.srv.URL + "/authorize",
			TokenEndpoint:         o.srv.URL + "/token",
			Scopes:                []string{"read"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	// A real Begin/Complete round trip stores the tokens in the vault.
	authURL, err := authorizer.Begin(t.Context(), conn.ID, "http://127.0.0.1:7700/connectors")
	if err != nil {
		t.Fatalf("Begin: %v", err)
	}
	parsed, err := url.Parse(authURL)
	if err != nil {
		t.Fatal(err)
	}
	code := "code-1"
	o.addCode(code, parsed.Query().Get("code_challenge"))
	if _, err := authorizer.Complete(t.Context(), parsed.Query().Get("state"), code); err != nil {
		t.Fatalf("Complete: %v", err)
	}

	gw := connectors.NewGateway(catalog, authorizer, "local")
	resolver := func(_ context.Context, thread string) connectors.Scope {
		switch thread {
		case "code-thread":
			return connectors.ScopeCode
		case "chat-thread":
			return connectors.ScopeChat
		}
		return connectors.ScopeBoth
	}
	handler := auth.Middleware(nil, config.Config{}, testAgentSecret)(Handler(&Deps{
		Connectors: gw, ConnectorScopes: resolver,
	}))

	codeTools := listToolNames(t, handler, "code-thread")
	if !slices.Contains(codeTools, "calendar__echo") {
		t.Fatalf("code tools = %v", codeTools)
	}
	chatTools := listToolNames(t, handler, "chat-thread")
	if slices.Contains(chatTools, "calendar__echo") {
		t.Fatalf("chat must not see a code connector: %v", chatTools)
	}

	text, isErr := callTool(t, handler, "code-thread", "calendar__echo", map[string]any{"text": "hi"})
	if isErr || text != "echo:hi" {
		t.Fatalf("call = %q isError=%v", text, isErr)
	}

	// An expired token is refreshed automatically before the next call.
	vault.expire(conn.ID)
	text, isErr = callTool(t, handler, "code-thread", "calendar__echo", map[string]any{"text": "again"})
	if isErr || text != "echo:again" {
		t.Fatalf("call after expiry = %q isError=%v", text, isErr)
	}
	if got := o.refreshCount(); got != 1 {
		t.Fatalf("refreshes = %d, want 1", got)
	}

	// In deferred exposure the connector tools are not listed directly: they
	// are reachable through tool_search and tool_call, still scoped per thread.
	deferred := auth.Middleware(nil, config.Config{}, testAgentSecret)(Handler(&Deps{
		Connectors: gw, ConnectorScopes: resolver,
	}))
	deferredTools := listToolNamesQuery(t, deferred, "code-thread", "tools=deferred")
	want := append(append([]string{}, deferredCore...), "tool_call", "tool_search")
	slices.Sort(want)
	slices.Sort(deferredTools)
	if !slices.Equal(deferredTools, want) {
		t.Fatalf("deferred tools:\n got %v\nwant %v", deferredTools, want)
	}
	if slices.Contains(deferredTools, "calendar__echo") {
		t.Fatalf("deferred exposure lists a connector tool directly: %v", deferredTools)
	}
	chatDeferred := listToolNamesQuery(t, deferred, "chat-thread", "tools=deferred")
	if slices.Contains(chatDeferred, "calendar__echo") {
		t.Fatalf("deferred chat must not list a code connector: %v", chatDeferred)
	}

	searchText, isErr := callToolQuery(t, deferred, "code-thread", "tools=deferred", "tool_search", map[string]any{"query": "echo"})
	if isErr {
		t.Fatalf("tool_search failed: %s", searchText)
	}
	var search toolSearchResult
	if err := json.Unmarshal([]byte(searchText), &search); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, tool := range search.Tools {
		if tool.Name == "calendar__echo" {
			found = true
			if tool.Group != "calendar" || len(tool.InputSchema) == 0 {
				t.Fatalf("connector search hit = %+v", tool)
			}
		}
	}
	if !found {
		t.Fatalf("tool_search echo did not return calendar__echo: %+v", search.Tools)
	}

	selectText, isErr := callToolQuery(t, deferred, "code-thread", "tools=deferred", "tool_search", map[string]any{"query": "select:calendar__echo"})
	if isErr {
		t.Fatalf("tool_search select failed: %s", selectText)
	}
	search = toolSearchResult{}
	if err := json.Unmarshal([]byte(selectText), &search); err != nil {
		t.Fatal(err)
	}
	if len(search.Tools) != 1 || search.Tools[0].Name != "calendar__echo" {
		t.Fatalf("select result = %+v", search.Tools)
	}

	text, isErr = callToolQuery(t, deferred, "code-thread", "tools=deferred", "tool_call", map[string]any{
		"name": "calendar__echo", "arguments": map[string]any{"text": "via deferred"},
	})
	if isErr || text != "echo:via deferred" {
		t.Fatalf("deferred tool_call = %q isError=%v", text, isErr)
	}
	text, isErr = callToolQuery(t, deferred, "chat-thread", "tools=deferred", "tool_call", map[string]any{
		"name": "calendar__echo", "arguments": map[string]any{"text": "nope"},
	})
	if !isErr || !strings.Contains(text, "not available in this thread") {
		t.Fatalf("deferred chat call = %q isError=%v", text, isErr)
	}
}

type stubGateway struct {
	mu           sync.Mutex
	toolsCalls   int
	versionCalls int
	tools        []connectors.Tool
}

func (g *stubGateway) Tools(_ context.Context, _ connectors.Scope) ([]connectors.Tool, error) {
	g.mu.Lock()
	g.toolsCalls++
	tools := g.tools
	g.mu.Unlock()
	return tools, nil
}

func (g *stubGateway) Call(context.Context, string, string, json.RawMessage) (*sdk.CallToolResult, error) {
	return nil, nil
}

func (g *stubGateway) ReadResource(context.Context, string, string) (*connectors.UIResource, error) {
	return nil, connectors.ErrNotFound
}

func (g *stubGateway) Test(context.Context, string) ([]connectors.Tool, error) { return nil, nil }
func (g *stubGateway) Status(context.Context) []connectors.ConnectorStatus     { return nil }
func (g *stubGateway) Invalidate(string)                                       {}
func (g *stubGateway) InvalidateAll()                                          {}

func (g *stubGateway) CatalogVersion() uint64 {
	g.mu.Lock()
	g.versionCalls++
	g.mu.Unlock()
	return 1
}

func TestHandlerConnectorsNoneSkipsExternalConnectors(t *testing.T) {
	gw := &stubGateway{
		tools: []connectors.Tool{
			{Connector: "slow", Name: "slow__ping", Description: "ping"},
		},
	}
	scopeCalls := 0
	handler := auth.Middleware(nil, config.Config{}, testAgentSecret)(Handler(&Deps{
		Connectors: gw,
		ConnectorScopes: func(context.Context, string) connectors.Scope {
			scopeCalls++
			return connectors.ScopeCode
		},
	}))

	native := listToolNamesQuery(t, handler, "code-thread", "connectors=none")
	if !slices.Contains(native, "get_task") {
		t.Fatalf("native tools missing get_task: %v", native)
	}
	if slices.Contains(native, "slow__ping") {
		t.Fatalf("connectors=none must not include external connector tools: %v", native)
	}
	if gw.toolsCalls != 0 || gw.versionCalls != 0 || scopeCalls != 0 {
		t.Fatalf("connectors=none must not query connectors (tools=%d version=%d scope=%d)", gw.toolsCalls, gw.versionCalls, scopeCalls)
	}

	deferredNative := listToolNamesQuery(t, handler, "code-thread", "tools=deferred&connectors=none")
	if !slices.Contains(deferredNative, "tool_search") || !slices.Contains(deferredNative, "tool_call") {
		t.Fatalf("deferred connectors=none missing deferred tools: %v", deferredNative)
	}
	if gw.toolsCalls != 0 || gw.versionCalls != 0 || scopeCalls != 0 {
		t.Fatalf("deferred connectors=none must not query connectors (tools=%d version=%d scope=%d)", gw.toolsCalls, gw.versionCalls, scopeCalls)
	}

	full := listToolNamesQuery(t, handler, "code-thread", "")
	if !slices.Contains(full, "slow__ping") {
		t.Fatalf("default request must include external connector tools: %v", full)
	}
	if gw.toolsCalls == 0 || gw.versionCalls == 0 || scopeCalls == 0 {
		t.Fatalf("default request must query connectors (tools=%d version=%d scope=%d)", gw.toolsCalls, gw.versionCalls, scopeCalls)
	}
}
