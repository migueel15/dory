package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/automation"
	"github.com/migueel15/dory/internal/config"
	"github.com/migueel15/dory/internal/data"
)

// The two handlers share the replicated rule for this test. Only the evaluator
// handles test events, history and cancellation. No real peer is contacted.
type automationPeer struct {
	automation.Peers
	handler http.Handler
	calls   int
}

func (p *automationPeer) Call(ctx context.Context, node, method, path string, in, out any) error {
	if node != "infra-admin" {
		return fmt.Errorf("unexpected evaluator %q", node)
	}
	p.calls++
	rec := httptest.NewRecorder()
	p.handler.ServeHTTP(rec, httptest.NewRequestWithContext(ctx, method, path, nil))
	if rec.Code >= 300 {
		return fmt.Errorf("%s %s: %d %s", method, path, rec.Code, rec.Body)
	}
	if out != nil {
		return json.Unmarshal(rec.Body.Bytes(), out)
	}
	return nil
}

func TestAutomationThreadCredential(t *testing.T) {
	s, _ := newFinishServer(t, Settings{})
	ctx := t.Context()
	nodes := func(context.Context) []automation.Node {
		return []automation.Node{{ID: s.Node.ID, Online: true}, {ID: "infra-admin", Online: true}}
	}
	remote := &Server{Automations: automation.New(automation.Options{Store: s.Store, Node: "infra-admin", Nodes: nodes})}
	peerMux := http.NewServeMux()
	peerMux.HandleFunc("GET /api/nodes/local/providers", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `[{"id":"demo","home":"private","installed":true,"enabled":true,"models":[{"slug":"default"},{"slug":"model","efforts":["high"]}]}]`)
	})
	remote.mountAutomations(peerMux)
	peerMux.Handle("/peer/v2/automations/", remote.AutomationPeerHandler())
	peer := &automationPeer{handler: peerMux}
	s.Automations = automation.New(automation.Options{Store: s.Store, Node: s.Node.ID, Threads: s.Threads, Nodes: nodes, Peers: peer})
	mux := http.NewServeMux()
	s.mountAutomations(mux)
	const secret = "test-secret"
	h := auth.Middleware(nil, config.Config{}, secret)(mux)
	newThread := func(node string) string {
		th, err := s.Store.Threads().Create(ctx, data.Thread{NodeID: node, RuntimeMode: "full-access"})
		if err != nil {
			t.Fatal(err)
		}
		return th.ID
	}
	parent, other := newThread(s.Node.ID), newThread("infra-admin")
	call := func(caller, method, path, body string, status int) string {
		t.Helper()
		req := httptest.NewRequestWithContext(ctx, method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+auth.AgentMCPToken(secret, caller))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != status {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, rec.Code, status, rec.Body)
		}
		return rec.Body.String()
	}
	const base = "/api/automations"
	const rule = `{"name":"demo","node_id":"infra-admin","trigger":{"source":"schedule","schedule":{"every_minutes":10}},"actions":[{"kind":"notify"}]}`
	var a automation.View
	raw := call(other, "POST", base+"?thread="+other, rule, 200)
	if err := json.Unmarshal([]byte(raw), &a); err != nil || a.CreatedIn != other || a.CreatedBy != "agent" || a.NodeID != "infra-admin" {
		t.Fatalf("create: %s, %v", raw, err)
	}
	q := "?thread=" + parent
	path := base + "/" + a.ID
	if !strings.Contains(call(parent, "GET", base+q, "", 200), a.ID) ||
		strings.Contains(call(parent, "GET", base+q+"&thread_id="+other, "", 200), a.ID) {
		t.Fatal("authentication and subscription filter are not independent")
	}
	edit := strings.Replace(rule, `"demo"`, `"edited","created_by":"user","created_in":"forged"`, 1)
	raw = call(parent, "PUT", path+q, edit, 200)
	if err := json.Unmarshal([]byte(raw), &a); err != nil || a.Name != "edited" || a.CreatedIn != other || a.CreatedBy != "agent" {
		t.Fatalf("edit: %s, %v", raw, err)
	}
	call(parent, "POST", path+"/pause"+q, "", 200)
	call(parent, "POST", path+"/resume"+q, "", 200)
	call(parent, "POST", path+"/test"+q, "", 204)
	var history struct{ Runs []automation.Run }
	raw = call(parent, "GET", path+"/runs"+q, "", 200)
	if err := json.Unmarshal([]byte(raw), &history); err != nil || len(history.Runs) != 1 || !history.Runs[0].Test {
		t.Fatalf("runs: %s, %v", raw, err)
	}
	call(parent, "POST", path+"/runs/"+history.Runs[0].ID+"/cancel"+q, "", 204)
	if !strings.Contains(call(parent, "GET", path+"/runs"+q, "", 200), automation.RunCancelled) || peer.calls != 4 {
		t.Fatalf("remote run was not cancelled, %d calls", peer.calls)
	}
	hook, err := s.Store.RelayWebhooks().Create(ctx, data.RelayWebhook{Name: "Generic", Kind: "generic", SealedSecrets: json.RawMessage(`{"test":"private"}`)})
	if err != nil {
		t.Fatal(err)
	}
	options := call(parent, "GET", base+"/options"+q+"&node_id=infra-admin&include_threads=true", "", 200)
	if !strings.Contains(options, hook.ID) || !strings.Contains(options, other) || !strings.Contains(options, "high") ||
		strings.Contains(options, "private") || strings.Contains(options, "default") {
		t.Fatalf("unexpected form options: %s", options)
	}
	call(parent, "GET", "/api/threads"+q, "", 401)
	call(parent, "GET", base+"?thread="+other, "", 401)
	call(parent, "GET", base, "", 401)
	call("missing", "GET", base+"?thread=missing", "", 403)
	if _, err := s.Store.Threads().Patch(ctx, parent, data.Fields{"runtime_mode": "approval-required"}); err != nil {
		t.Fatal(err)
	}
	call(parent, "GET", base+q+"&full_access=true", "", 403)
	call(parent, "POST", base+q, `{"runtime_mode":"full-access"}`, 403)
	call(parent, "DELETE", path+q, "", 403)
	if _, err := s.Store.Threads().Patch(ctx, parent, data.Fields{"runtime_mode": "full-access"}); err != nil {
		t.Fatal(err)
	}
	call(parent, "DELETE", path+q, "", 204)
	call(other, "GET", path+"/runs?thread="+other, "", 404)
}
