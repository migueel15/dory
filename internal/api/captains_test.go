package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/runtime"
)

func TestCaptainEndpoints(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	db, err := localdb.Open(ctx, filepath.Join(dir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	state := nodestate.New(db)
	rt := runtime.NewManager(db, store, "node-a", dir, state, nil)
	threads := &app.Threads{Store: store, Runtime: rt, Node: "node-a"}
	srv := &Server{
		Store:   store,
		Runtime: rt,
		Threads: threads,
		Node:    Node{ID: "node-a"},
	}
	mux := http.NewServeMux()
	srv.mountThreads(mux)

	for _, id := range []string{"cap-1", "crew-1"} {
		th := data.Thread{
			ID:       id,
			NodeID:   "node-a",
			Title:    id,
			Kind:     "implement",
			Mode:     "code",
			Provider: "codex",
			Model:    "gpt-5",
		}
		if _, err := rt.Register(ctx, th, dir, ""); err != nil {
			t.Fatal(err)
		}
	}

	postAction := func(threadID string, payload map[string]any) *httptest.ResponseRecorder {
		body, _ := json.Marshal(payload)
		req := httptest.NewRequest(http.MethodPost, "/api/threads/"+threadID+"/actions", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}

	rec := postAction("cap-1", map[string]any{"action": "set_captain", "captain": true})
	if rec.Code != http.StatusOK {
		t.Fatalf("set_captain status=%d body=%s", rec.Code, rec.Body.String())
	}
	var promoted data.Thread
	if err := json.Unmarshal(rec.Body.Bytes(), &promoted); err != nil {
		t.Fatal(err)
	}
	if !runtime.IsCaptain(promoted) {
		t.Fatal("expected promoted thread")
	}

	rec = postAction("crew-1", map[string]any{"action": "assign_captain", "captain_id": "cap-1"})
	if rec.Code != http.StatusOK {
		t.Fatalf("assign_captain status=%d body=%s", rec.Code, rec.Body.String())
	}

	rec = postAction("cap-1", map[string]any{
		"action":                    "set_captain_instructions",
		"captain_instructions":      "Keep PRs small.",
		"captain_crew_instructions": "Do not touch vendor/.",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("set_captain_instructions status=%d body=%s", rec.Code, rec.Body.String())
	}

	getReq := httptest.NewRequest(http.MethodGet, "/api/threads/cap-1/captain", nil)
	getRec := httptest.NewRecorder()
	mux.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET captain status=%d body=%s", getRec.Code, getRec.Body.String())
	}
	var overview CaptainOverview
	if err := json.Unmarshal(getRec.Body.Bytes(), &overview); err != nil {
		t.Fatal(err)
	}
	if overview.CaptainID != "cap-1" {
		t.Fatalf("expected captain_id cap-1, got %q", overview.CaptainID)
	}
	if overview.CaptainInstructions != "Keep PRs small." || overview.CaptainCrewInstructions != "Do not touch vendor/." {
		t.Fatalf("unexpected overview instructions: %q / %q", overview.CaptainInstructions, overview.CaptainCrewInstructions)
	}
	if len(overview.Crew) != 1 || overview.Crew[0].ID != "crew-1" {
		t.Fatalf("expected crew-1 in overview, got %+v", overview.Crew)
	}
}
