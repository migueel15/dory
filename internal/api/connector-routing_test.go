package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/connectors"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

// Only the mesh transport is replaced. Both gateways and the owner's HTTP
// handlers, MCP client and loopback listener use the production protocol.
type connectorLink struct {
	owner   http.Handler
	offline bool
	calls   int
}

func (l *connectorLink) Call(ctx context.Context, node, method, path string, in, out any) error {
	if node != "node-a" || l.offline {
		return errors.New("owner unavailable")
	}
	l.calls++
	raw, err := json.Marshal(in)
	if err != nil {
		return err
	}
	w := httptest.NewRecorder()
	l.owner.ServeHTTP(w, httptest.NewRequestWithContext(ctx, method, path, bytes.NewReader(raw)))
	if w.Code != 200 {
		return errors.New(w.Body.String())
	}
	return json.Unmarshal(w.Body.Bytes(), out)
}

func TestConnectorLoopbackThroughOwner(t *testing.T) {
	s, mux := newConnectorAPIServer(t)
	server := sdk.NewServer(&sdk.Implementation{Name: "local", Version: "1"}, nil)
	sdk.AddTool(server, &sdk.Tool{Name: "echo"}, func(_ context.Context, _ *sdk.CallToolRequest, in struct {
		Text string `json:"text"`
	}) (*sdk.CallToolResult, any, error) { return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: in.Text}}}, nil, nil })
	handler := sdk.NewStreamableHTTPHandler(func(*http.Request) *sdk.Server { return server }, &sdk.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/desktop/mcp" {
			http.NotFound(w, r)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	defer app.Close()
	w := connectorCall(t, mux, "POST", "/api/nodes/node-a/connectors", `{"name":"Desktop","slug":"desktop","url":"`+app.URL+`/desktop/mcp","auth":"none","enabled":true}`, 201)
	var c connectors.Connector
	if err := json.Unmarshal(w.Body.Bytes(), &c); err != nil || c.OwnerNode != "node-a" || c.URL != app.URL+"/desktop/mcp" {
		t.Fatalf("created: %s", w.Body)
	}
	s.ConnectorGateway = connectors.NewGateway(s.ConnectorCatalog, s.ConnectorAuth, "node-a")
	link := &connectorLink{owner: s.ConnectorPeerHandler()}
	client := connectors.NewGateway(s.ConnectorCatalog, s.ConnectorAuth, "node-b", connectors.WithPeerForwarder(connectors.MeshForwarder{Client: link}))
	tools, err := client.Tools(t.Context(), connectors.ScopeBoth)
	if err != nil || len(tools) != 1 || tools[0].Name != "desktop__echo" {
		t.Fatalf("tools: %v %v", tools, err)
	}
	res, err := client.Call(t.Context(), c.ID, "desktop__echo", json.RawMessage(`{"text":"desde B"}`))
	if err != nil || link.calls != 2 || len(res.Content) != 1 || res.Content[0].(*sdk.TextContent).Text != "desde B" {
		t.Fatalf("call: %v %v", res, err)
	}
	link.offline = true
	if _, err := client.Call(t.Context(), c.ID, "echo", nil); err == nil {
		t.Fatal("fell back to caller's loopback")
	}
	if status := client.Status(t.Context()); len(status) != 1 || status[0].Status != connectors.StatusError {
		t.Fatalf("offline: %v", status)
	}
}

type activationAuthorizer struct {
	stubAuthorizer
	port uint16
}

func (a *activationAuthorizer) BeginAndEnable(ctx context.Context, id string, port uint16) (string, error) {
	a.port = port
	return a.Begin(ctx, id, "")
}

func TestConnectorActivation(t *testing.T) {
	for _, tc := range []struct {
		name    string
		auth    connectors.AuthKind
		failure error
		oauth   bool
	}{
		{"public", connectors.AuthNone, nil, false},
		{"oauth", connectors.AuthNone, errors.New("HTTP 401 Unauthorized"), true},
		{"token", connectors.AuthBearer, errors.New("HTTP 401 Unauthorized"), false},
		{"offline", connectors.AuthNone, errors.New("connection refused"), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, mux := newConnectorAPIServer(t)
			auth := &activationAuthorizer{}
			s.ConnectorAuth = auth
			s.ConnectorGateway = &stubGateway{testErr: tc.failure}
			c, err := s.ConnectorCatalog.Save(t.Context(), connectors.Connector{Name: "App", Slug: "app", URL: "http://localhost:3845/mcp", Auth: tc.auth, OwnerNode: "node-a"})
			if err != nil {
				t.Fatal(err)
			}
			w := httptest.NewRecorder()
			if tc.oauth {
				s.ConnectorPeerHandler().ServeHTTP(w, httptest.NewRequest("POST", "/peer/v2/connectors/"+c.ID+"/activate", strings.NewReader(`{"port":7854}`)))
				if auth.port != 7854 || !strings.Contains(w.Body.String(), "auth_url") {
					t.Fatal(w.Body.String())
				}
			} else {
				mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/nodes/local/connectors/"+c.ID+"/activate", nil))
			}
			got, err := s.ConnectorCatalog.Get(t.Context(), c.ID)
			if err != nil || got.Enabled != (tc.failure == nil) || (got.Auth == connectors.AuthOAuth) != tc.oauth || (w.Code == 200) != (tc.failure == nil || tc.oauth) || (len(auth.begun) > 0) != tc.oauth {
				t.Fatalf("activation: %+v %v %d %s", got, err, w.Code, w.Body)
			}
		})
	}
}
