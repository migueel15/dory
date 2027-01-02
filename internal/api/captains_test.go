package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"testing"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/github"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/runtime"
)

type captainTestEnv struct {
	t        *testing.T
	node     string
	store    *data.Store
	rt       *runtime.Manager
	tasks    *app.Tasks
	mux      *http.ServeMux
	postFunc func(string, map[string]any) *httptest.ResponseRecorder
}

func newCaptainTestEnv(t *testing.T) *captainTestEnv {
	t.Helper()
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
	node := log.Node()
	state := nodestate.New(db)
	rt := runtime.NewManager(db, store, node, dir, state, nil)
	threads := &app.Threads{Store: store, Runtime: rt, Node: node}
	tasks := &app.Tasks{Store: store, Threads: threads, Node: node}
	srv := &Server{
		Store:   store,
		Runtime: rt,
		Threads: threads,
		Tasks:   tasks,
		Node:    Node{ID: node},
	}
	mux := http.NewServeMux()
	srv.mountThreads(mux)
	return &captainTestEnv{
		t:     t,
		node:  node,
		store: store,
		rt:    rt,
		tasks: tasks,
		mux:   mux,
		postFunc: func(threadID string, payload map[string]any) *httptest.ResponseRecorder {
			body, _ := json.Marshal(payload)
			req := httptest.NewRequest(http.MethodPost, "/api/threads/"+threadID+"/actions", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			return rec
		},
	}
}

func (e *captainTestEnv) registerThread(id string) {
	e.t.Helper()
	th := data.Thread{
		ID:       id,
		NodeID:   e.node,
		Title:    id,
		Kind:     "implement",
		Mode:     "code",
		Provider: "codex",
		Model:    "gpt-5",
	}
	if _, err := e.rt.Register(e.t.Context(), th, e.t.TempDir(), ""); err != nil {
		e.t.Fatal(err)
	}
}

func (e *captainTestEnv) overview(id string) CaptainOverview {
	e.t.Helper()
	getReq := httptest.NewRequest(http.MethodGet, "/api/threads/"+id+"/captain", nil)
	getRec := httptest.NewRecorder()
	e.mux.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		e.t.Fatalf("GET captain status=%d body=%s", getRec.Code, getRec.Body.String())
	}
	var out CaptainOverview
	if err := json.Unmarshal(getRec.Body.Bytes(), &out); err != nil {
		e.t.Fatal(err)
	}
	return out
}

type captainPullSource struct {
	pulls []github.Pull
}

func (s captainPullSource) Open(context.Context, bool) (*github.Overview, error) {
	return &github.Overview{Pulls: s.pulls}, nil
}

func (s captainPullSource) PullState(context.Context, string, *int64, string) (github.PullStatus, error) {
	return github.PullStatus{}, nil
}

func TestCaptainEndpoints(t *testing.T) {
	env := newCaptainTestEnv(t)

	for _, id := range []string{"cap-1", "crew-1"} {
		env.registerThread(id)
	}

	rec := env.postFunc("cap-1", map[string]any{"action": "set_captain", "captain": true})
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

	rec = env.postFunc("crew-1", map[string]any{"action": "assign_captain", "captain_id": "cap-1"})
	if rec.Code != http.StatusOK {
		t.Fatalf("assign_captain status=%d body=%s", rec.Code, rec.Body.String())
	}

	rec = env.postFunc("cap-1", map[string]any{
		"action":                    "set_captain_instructions",
		"captain_instructions":      "Keep PRs small.",
		"captain_crew_instructions": "Do not touch vendor/.",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("set_captain_instructions status=%d body=%s", rec.Code, rec.Body.String())
	}

	overview := env.overview("cap-1")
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

func TestCaptainOverviewDetails(t *testing.T) {
	env := newCaptainTestEnv(t)
	ctx := t.Context()
	for _, id := range []string{"cap-1", "crew-1", "crew-2", "outsider"} {
		env.registerThread(id)
	}
	for _, payload := range []struct {
		id   string
		body map[string]any
	}{
		{"cap-1", map[string]any{"action": "set_captain", "captain": true}},
		{"crew-1", map[string]any{"action": "assign_captain", "captain_id": "cap-1"}},
		{"crew-2", map[string]any{"action": "assign_captain", "captain_id": "cap-1"}},
	} {
		if rec := env.postFunc(payload.id, payload.body); rec.Code != http.StatusOK {
			t.Fatalf("%s status=%d body=%s", payload.id, rec.Code, rec.Body.String())
		}
	}
	if err := env.store.ArchiveThread(ctx, "crew-2"); err != nil {
		t.Fatal(err)
	}

	proj, err := env.store.Projects().Create(ctx, data.Project{Name: "Demo"})
	if err != nil {
		t.Fatal(err)
	}
	repo, err := env.store.Repositories().Create(ctx, data.Repository{ProjectID: proj.ID, RemoteURL: "https://github.com/o/r.git"})
	if err != nil {
		t.Fatal(err)
	}
	for _, link := range []struct {
		threadID string
		number   int64
	}{
		{"cap-1", 30},
		{"crew-1", 31},
		{"crew-2", 31},
	} {
		if _, err := env.store.ThreadPulls().Link(ctx, link.threadID, repo.ID, link.number, "feat/pr", "manual"); err != nil {
			t.Fatal(err)
		}
	}
	src := captainPullSource{pulls: []github.Pull{
		{Repo: "o/r", Number: 30, HeadRef: "feat/pr", Title: "Cap PR", CI: "SUCCESS", CIPassed: 2},
		{Repo: "o/r", Number: 31, HeadRef: "feat/pr", Title: "Crew PR", Draft: true},
	}}
	if _, _, err := env.tasks.RefreshPulls(ctx, src); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.ThreadPulls().Link(ctx, "crew-2", repo.ID, 32, "feat/merged", "manual"); err != nil {
		t.Fatal(err)
	}
	if err := env.tasks.RecordPullState(ctx, "o/r", 32, "merged"); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.ThreadPulls().Link(ctx, "outsider", repo.ID, 33, "feat/out", "manual"); err != nil {
		t.Fatal(err)
	}

	questionID, err := env.rt.AskAsync(ctx, "crew-1", []runtime.Question{{Question: "¿Qué formato prefieres?", Header: "Salida"}})
	if err != nil {
		t.Fatal(err)
	}
	if err := env.store.SetThreadState(ctx, "crew-1", "error", "el agente se detuvo"); err != nil {
		t.Fatal(err)
	}

	overview := env.overview("cap-1")
	if len(overview.Requests) != 1 {
		t.Fatalf("expected the async question in requests, got %+v", overview.Requests)
	}
	item := overview.Requests[0]
	if item.ThreadID != "crew-1" || item.ThreadTitle != "crew-1" || item.Request.ID != questionID || item.Request.Kind != "question" || len(item.Request.Questions) != 1 || item.Request.Questions[0].Question != "¿Qué formato prefieres?" {
		t.Fatalf("unexpected request: %+v", item)
	}
	if len(overview.Errors) != 1 || overview.Errors[0].ThreadID != "crew-1" || overview.Errors[0].Text != "el agente se detuvo" {
		t.Fatalf("unexpected errors: %+v", overview.Errors)
	}
	byNumber := map[int]app.CardPull{}
	for _, pull := range overview.Pulls {
		byNumber[pull.Number] = pull
	}
	if len(byNumber) != 3 {
		t.Fatalf("expected 3 pulls, got %+v", overview.Pulls)
	}
	if _, ok := byNumber[33]; ok {
		t.Fatal("pull of an outsider thread was included")
	}
	if p := byNumber[30]; p.Repo != "o/r" || p.Title != "Cap PR" || p.State != "open" || p.CI != "SUCCESS" || p.CIPassed != 2 || len(p.ThreadIDs) != 1 || p.ThreadIDs[0] != "cap-1" {
		t.Fatalf("unexpected pull 30: %+v", p)
	}
	if p := byNumber[31]; p.State != "draft" || p.Title != "Crew PR" || len(p.ThreadIDs) != 2 || !slices.Contains(p.ThreadIDs, "crew-1") || !slices.Contains(p.ThreadIDs, "crew-2") {
		t.Fatalf("unexpected pull 31: %+v", p)
	}
	if p := byNumber[32]; p.State != "merged" || len(p.ThreadIDs) != 1 || p.ThreadIDs[0] != "crew-2" {
		t.Fatalf("unexpected pull 32: %+v", p)
	}
}
