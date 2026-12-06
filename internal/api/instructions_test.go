package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/agentinstructions"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
)

func TestInstructionsAPI(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	db, err := localdb.Open(ctx, filepath.Join(dir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := agentinstructions.New(data.New(db, log))
	home := filepath.Join(dir, "home")
	path := filepath.Join(home, ".claude", "CLAUDE.md")
	rec := &agentinstructions.Reconciler{
		Store: store, Node: log.Node(), State: nodestate.New(db), DataDir: dir,
		Targets:   func() map[string]string { return map[string]string{"claude": path} },
		Installed: func(context.Context) []string { return []string{"claude"} },
	}
	s := &Server{Store: data.New(db, log), Instructions: rec, Node: Node{ID: "local"}}
	mux := http.NewServeMux()
	s.mountInstructions(mux)

	call := func(method, target, body string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, target, strings.NewReader(body))
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}

	if w := call("GET", "/api/instructions", ""); w.Code != http.StatusOK {
		t.Fatalf("GET instructions: %d %s", w.Code, w.Body)
	}
	if w := call("PUT", "/api/instructions/general", `{"body_md":"Sé breve.","version":0}`); w.Code != http.StatusOK {
		t.Fatalf("PUT general: %d %s", w.Code, w.Body)
	}
	if w := call("PUT", "/api/instructions/general", `{"body_md":"otra","version":0}`); w.Code != http.StatusConflict {
		t.Fatalf("stale PUT must be 409, got %d %s", w.Code, w.Body)
	}
	if w := call("PUT", "/api/instructions/code", `{"body_md":"Usa tests.","version":0}`); w.Code != http.StatusOK {
		t.Fatalf("PUT code: %d %s", w.Code, w.Body)
	}
	if err := rec.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	w := call("GET", "/api/nodes/local/instructions/states", "")
	if w.Code != http.StatusOK {
		t.Fatalf("states: %d %s", w.Code, w.Body)
	}
	var states []agentinstructions.State
	if err := json.Unmarshal(w.Body.Bytes(), &states); err != nil || len(states) != 1 || states[0].Status != agentinstructions.StatusOK {
		t.Fatalf("states %s (%v)", w.Body, err)
	}
	// A foreign file blocks the install until the node resolves it.
	if err := os.WriteFile(path, []byte("a mano"), 0o644); err != nil {
		t.Fatal(err)
	}
	if w := call("POST", "/api/nodes/local/instructions/resolve", `{"harness":"claude","action":"restore"}`); w.Code != http.StatusOK {
		t.Fatalf("resolve restore: %d %s", w.Code, w.Body)
	}
	raw, err := os.ReadFile(path)
	if err != nil || !strings.Contains(string(raw), "Sé breve.") {
		t.Fatalf("restored file %q %v", raw, err)
	}
	if w := call("POST", "/api/nodes/local/instructions/resolve", `{"harness":"claude","action":"adopt"}`); w.Code != http.StatusBadRequest {
		t.Fatalf("adopt without a document must be 400, got %d %s", w.Code, w.Body)
	}
}
