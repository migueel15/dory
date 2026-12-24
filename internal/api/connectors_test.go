package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/connectors"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
	"golang.org/x/oauth2"
)

// stubAuthorizer drives the OAuth routes without a real authorization server.
type stubAuthorizer struct {
	authURL      string
	begun        []string
	states       map[string]string
	disconnected []string
}

func (a *stubAuthorizer) Begin(_ context.Context, connectorID, _ string) (string, error) {
	a.begun = append(a.begun, connectorID)
	if a.authURL == "" {
		return "https://auth.example/authorize", nil
	}
	return a.authURL, nil
}

func (a *stubAuthorizer) Complete(_ context.Context, state, code string) (string, error) {
	id := a.states[state]
	if id == "" {
		return "", connectors.ErrInvalid.Msgf("unknown oauth state")
	}
	return id, nil
}

func (a *stubAuthorizer) Token(context.Context, string) (*oauth2.Token, error) {
	return nil, nil
}

func (a *stubAuthorizer) Disconnect(_ context.Context, connectorID string) error {
	a.disconnected = append(a.disconnected, connectorID)
	return nil
}

// stubGateway reports fixed connector state and records invalidations.
type stubGateway struct {
	status      map[string]connectors.ConnectorStatus
	tools       []connectors.Tool
	testErr     error
	invalidated []string
}

func (g *stubGateway) Tools(context.Context, connectors.Scope) ([]connectors.Tool, error) {
	return g.tools, nil
}

func (g *stubGateway) Call(context.Context, string, string, json.RawMessage) (*sdk.CallToolResult, error) {
	return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: "ok"}}}, nil
}

func (g *stubGateway) ReadResource(context.Context, string, string) (*connectors.UIResource, error) {
	return nil, connectors.ErrNotFound
}

func (g *stubGateway) Test(context.Context, string) ([]connectors.Tool, error) {
	if g.testErr != nil {
		return nil, g.testErr
	}
	return g.tools, nil
}

func (g *stubGateway) Status(context.Context) []connectors.ConnectorStatus {
	out := make([]connectors.ConnectorStatus, 0, len(g.status))
	for _, st := range g.status {
		out = append(out, st)
	}
	return out
}

func (g *stubGateway) Invalidate(id string)   { g.invalidated = append(g.invalidated, id) }
func (g *stubGateway) InvalidateAll()         {}
func (g *stubGateway) CatalogVersion() uint64 { return 1 }

func newConnectorAPIServer(t *testing.T) (*Server, *http.ServeMux) {
	t.Helper()
	ctx := t.Context()
	db, err := localdb.Open(ctx, filepath.Join(t.TempDir(), "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	vault, err := connectors.NewVault(db, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{
		Node:                 Node{ID: "node-a"},
		ConnectorCatalog:     connectors.NewCatalog(store),
		ConnectorVault:       vault,
		ConnectorAuth:        &stubAuthorizer{},
		ConnectorGateway:     &stubGateway{status: map[string]connectors.ConnectorStatus{}},
		ConnectorRedirectURI: "http://127.0.0.1:7700/api/connectors/oauth/callback",
	}
	mux := http.NewServeMux()
	s.mountConnectors(mux)
	return s, mux
}

func connectorCall(t *testing.T, mux *http.ServeMux, method, path, body string, status int) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(method, path, strings.NewReader(body)))
	if w.Code != status {
		t.Fatalf("%s %s = %d, want %d (%s)", method, path, w.Code, status, w.Body)
	}
	return w
}

func TestConnectorCRUDAndSecretsStayHidden(t *testing.T) {
	s, mux := newConnectorAPIServer(t)

	w := connectorCall(t, mux, http.MethodPost, "/api/connectors",
		`{"slug":"notion","name":"Notion","url":"https://mcp.notion.com/mcp","scope":"both","enabled":true,"auth":"byo_oauth"}`, http.StatusCreated)
	var created ConnectorView
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.ID == "" || created.Slug != "notion" || !created.Enabled {
		t.Fatalf("created = %+v", created)
	}

	// The secrets route is write-only.
	connectorCall(t, mux, http.MethodPut, "/api/connectors/"+created.ID+"/credentials",
		`{"client_id":"public-id","client_secret":"super-secret"}`, http.StatusOK)

	list := connectorCall(t, mux, http.MethodGet, "/api/connectors", "", http.StatusOK)
	if strings.Contains(list.Body.String(), "super-secret") || strings.Contains(list.Body.String(), `"client_secret":`) {
		t.Fatalf("GET leaked a secret: %s", list.Body)
	}
	var views []ConnectorView
	if err := json.Unmarshal(list.Body.Bytes(), &views); err != nil {
		t.Fatal(err)
	}
	if len(views) != 1 || !views[0].HasClientSecret || views[0].OAuth.ClientID != "public-id" || views[0].OwnerNode != "node-a" {
		t.Fatalf("view = %+v", views)
	}

	w = connectorCall(t, mux, http.MethodPut, "/api/connectors/"+created.ID,
		`{"slug":"notion","name":"Notion 2","url":"https://mcp.notion.com/mcp","scope":"code","enabled":true,"auth":"byo_oauth"}`, http.StatusOK)
	var updated ConnectorView
	if err := json.Unmarshal(w.Body.Bytes(), &updated); err != nil {
		t.Fatal(err)
	}
	if updated.Name != "Notion 2" || updated.Scope != connectors.ScopeCode {
		t.Fatalf("updated = %+v", updated)
	}

	connectorCall(t, mux, http.MethodPut, "/api/connectors/"+created.ID+"/enabled", `{"enabled":false}`, http.StatusOK)
	conn, err := s.ConnectorCatalog.Get(t.Context(), created.ID)
	if err != nil || conn.Enabled {
		t.Fatalf("connector = %+v, err = %v", conn, err)
	}

	connectorCall(t, mux, http.MethodDelete, "/api/connectors/"+created.ID, "", http.StatusNoContent)
	list = connectorCall(t, mux, http.MethodGet, "/api/connectors", "", http.StatusOK)
	if got := strings.TrimSpace(list.Body.String()); got != "[]" {
		t.Fatalf("list after archive = %s", got)
	}
	if _, ok, err := s.ConnectorVault.Get(t.Context(), created.ID); err != nil || ok {
		t.Fatalf("vault still has credentials: ok=%v err=%v", ok, err)
	}
}

func TestConnectorCredentialsValidation(t *testing.T) {
	_, mux := newConnectorAPIServer(t)

	w := connectorCall(t, mux, http.MethodPost, "/api/connectors",
		`{"slug":"gmail","name":"Gmail","url":"https://gmailmcp.googleapis.com/mcp/v1","auth":"byo_oauth"}`, http.StatusCreated)
	var byo ConnectorView
	if err := json.Unmarshal(w.Body.Bytes(), &byo); err != nil {
		t.Fatal(err)
	}

	w = connectorCall(t, mux, http.MethodPut, "/api/connectors/"+byo.ID+"/credentials",
		`{"client_id":"only-id"}`, http.StatusBadRequest)
	var envelope struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	if envelope.Error.Code != string(connectors.ErrCredentials.Code) {
		t.Fatalf("code = %q", envelope.Error.Code)
	}

	w = connectorCall(t, mux, http.MethodPost, "/api/connectors",
		`{"slug":"remote","name":"Remoto","url":"https://example.com/mcp","auth":"bearer"}`, http.StatusCreated)
	var bearer ConnectorView
	if err := json.Unmarshal(w.Body.Bytes(), &bearer); err != nil {
		t.Fatal(err)
	}
	connectorCall(t, mux, http.MethodPut, "/api/connectors/"+bearer.ID+"/credentials",
		`{"bearer_token":"token-secret"}`, http.StatusOK)
	list := connectorCall(t, mux, http.MethodGet, "/api/connectors", "", http.StatusOK)
	if strings.Contains(list.Body.String(), "token-secret") {
		t.Fatalf("GET leaked the bearer token: %s", list.Body)
	}

	connectorCall(t, mux, http.MethodPut, "/api/connectors/"+bearer.ID+"/credentials",
		`{"client_id":"x"}`, http.StatusBadRequest)
}

func TestConnectorPresetsCarryRedirectURI(t *testing.T) {
	_, mux := newConnectorAPIServer(t)
	w := connectorCall(t, mux, http.MethodGet, "/api/connectors/presets", "", http.StatusOK)
	var out ConnectorPresets
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Presets) == 0 || out.RedirectURI != "http://127.0.0.1:7700/api/connectors/oauth/callback" {
		t.Fatalf("presets = %+v", out)
	}
	if _, ok := connectors.PresetBySlug(out.Presets[0].Slug); !ok {
		t.Fatalf("unexpected preset %q", out.Presets[0].Slug)
	}
}

func TestConnectorOAuthFlowAndTest(t *testing.T) {
	s, mux := newConnectorAPIServer(t)
	auth := &stubAuthorizer{authURL: "https://auth.example/authorize?state=abc", states: map[string]string{"abc": ""}}
	gateway := &stubGateway{
		status: map[string]connectors.ConnectorStatus{},
		tools:  []connectors.Tool{{Name: "notion__search", Description: "Busca"}},
	}
	s.ConnectorAuth = auth
	s.ConnectorGateway = gateway

	w := connectorCall(t, mux, http.MethodPost, "/api/connectors",
		`{"slug":"notion","name":"Notion","url":"https://mcp.notion.com/mcp","auth":"oauth"}`, http.StatusCreated)
	var conn ConnectorView
	if err := json.Unmarshal(w.Body.Bytes(), &conn); err != nil {
		t.Fatal(err)
	}
	auth.states["abc"] = conn.ID
	checkInvalidation := func() {
		t.Helper()
		if len(gateway.invalidated) != 1 || gateway.invalidated[0] != conn.ID {
			t.Fatalf("invalidated = %v, want [%s]", gateway.invalidated, conn.ID)
		}
		gateway.invalidated = nil
	}
	checkInvalidation()

	w = connectorCall(t, mux, http.MethodPost, "/api/connectors/"+conn.ID+"/connect", "", http.StatusOK)
	var connect struct {
		AuthURL string `json:"auth_url"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &connect); err != nil {
		t.Fatal(err)
	}
	if connect.AuthURL != auth.authURL || len(auth.begun) != 1 || auth.begun[0] != conn.ID {
		t.Fatalf("connect = %+v, begun = %v", connect, auth.begun)
	}

	callback := connectorCall(t, mux, http.MethodGet, "/api/connectors/oauth/callback?state=abc&code=code-1", "", http.StatusOK)
	checkInvalidation()
	if !strings.Contains(callback.Body.String(), "Conector conectado") || !strings.Contains(callback.Body.String(), "window.close") {
		t.Fatalf("callback page = %s", callback.Body)
	}
	connectorCall(t, mux, http.MethodGet, "/api/connectors/oauth/callback?error=access_denied", "", http.StatusBadRequest)
	connectorCall(t, mux, http.MethodGet, "/api/connectors/oauth/callback?state=unknown&code=x", "", http.StatusBadRequest)

	connectorCall(t, mux, http.MethodPost, "/api/connectors/"+conn.ID+"/disconnect", "", http.StatusNoContent)
	checkInvalidation()
	if len(auth.disconnected) != 1 || auth.disconnected[0] != conn.ID {
		t.Fatalf("disconnected = %v", auth.disconnected)
	}

	w = connectorCall(t, mux, http.MethodPost, "/api/connectors/"+conn.ID+"/test", "", http.StatusOK)
	var test struct {
		OK    bool              `json:"ok"`
		Tools []connectors.Tool `json:"tools"`
		Count int               `json:"count"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &test); err != nil {
		t.Fatal(err)
	}
	if !test.OK || test.Count != 1 || len(test.Tools) != 1 || test.Tools[0].Name != "notion__search" {
		t.Fatalf("test = %+v", test)
	}
	if len(gateway.invalidated) != 0 {
		t.Fatalf("unexpected invalidation during test: %v", gateway.invalidated)
	}
}

func TestConnectorPeerRoutes(t *testing.T) {
	s, _ := newConnectorAPIServer(t)
	gateway := &stubGateway{tools: []connectors.Tool{{Name: "notion__search"}}}
	s.ConnectorGateway = gateway
	peer := s.ConnectorPeerHandler()
	if peer == nil {
		t.Fatal("no peer handler")
	}

	w := httptest.NewRecorder()
	peer.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/peer/v2/connectors/c1/tools", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "notion__search") {
		t.Fatalf("tools = %d %s", w.Code, w.Body)
	}

	w = httptest.NewRecorder()
	peer.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/peer/v2/connectors/c1/call",
		strings.NewReader(`{"tool":"notion__search","arguments":{"q":"x"}}`)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "content") {
		t.Fatalf("call = %d %s", w.Code, w.Body)
	}
}

func TestConnectorTestReturnsNeedsAuthCode(t *testing.T) {
	s, mux := newConnectorAPIServer(t)
	s.ConnectorGateway = &stubGateway{testErr: connectors.ErrNeedsAuth.With("connector_id", "c1")}
	w := connectorCall(t, mux, http.MethodPost, "/api/connectors/c1/test", "", http.StatusConflict)
	var envelope struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	if envelope.Error.Code != string(connectors.ErrNeedsAuth.Code) {
		t.Fatalf("code = %q", envelope.Error.Code)
	}
	if errors.Is(connectors.ErrNeedsAuth, connectors.ErrNotFound) {
		t.Fatal("sentinels must not match")
	}
}
