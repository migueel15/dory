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

func TestCaptainOverviewEmptyCrew(t *testing.T) {
	env := newCaptainTestEnv(t)
	env.registerThread("cap-1")
	if rec := env.postFunc("cap-1", map[string]any{"action": "set_captain", "captain": true}); rec.Code != http.StatusOK {
		t.Fatalf("set_captain status=%d body=%s", rec.Code, rec.Body.String())
	}
	overview := env.overview("cap-1")
	if overview.Crew == nil || len(overview.Crew) != 0 {
		t.Fatalf("expected empty crew, got %+v", overview.Crew)
	}
	if overview.Requests == nil || len(overview.Requests) != 0 {
		t.Fatalf("expected empty requests, got %+v", overview.Requests)
	}
	if overview.Pulls == nil || len(overview.Pulls) != 0 {
		t.Fatalf("expected empty pulls, got %+v", overview.Pulls)
	}
	if overview.Errors == nil || len(overview.Errors) != 0 {
		t.Fatalf("expected empty errors, got %+v", overview.Errors)
	}
}

func TestCaptainOverviewDetails(t *testing.T) {
	env := newCaptainTestEnv(t)
	ctx := t.Context()
	for _, id := range []string{"cap-1", "crew-1", "crew-2", "outsider"} {
		env.registerThread(id)
	}
	if _, err := env.store.Threads().Create(ctx, data.Thread{
		ID:       "remote-1",
		NodeID:   "remote-node",
		Title:    "remote-1",
		Kind:     "implement",
		Mode:     "code",
		Provider: "codex",
	}); err != nil {
		t.Fatal(err)
	}
	for _, payload := range []struct {
		id   string
		body map[string]any
	}{
		{"cap-1", map[string]any{"action": "set_captain", "captain": true}},
		{"crew-1", map[string]any{"action": "assign_captain", "captain_id": "cap-1"}},
		{"crew-2", map[string]any{"action": "assign_captain", "captain_id": "cap-1"}},
		{"remote-1", map[string]any{"action": "assign_captain", "captain_id": "cap-1"}},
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
	repo2, err := env.store.Repositories().Create(ctx, data.Repository{ProjectID: proj.ID, RemoteURL: "https://github.com/other/r2.git"})
	if err != nil {
		t.Fatal(err)
	}
	for _, link := range []struct {
		threadID string
		repoID   string
		number   int64
	}{
		{"cap-1", repo.ID, 30},
		{"crew-1", repo.ID, 31},
		{"crew-2", repo.ID, 31},
		{"crew-1", repo2.ID, 31},
		{"remote-1", repo.ID, 40},
	} {
		if _, err := env.store.ThreadPulls().Link(ctx, link.threadID, link.repoID, link.number, "feat/pr", "manual"); err != nil {
			t.Fatal(err)
		}
	}
	src := captainPullSource{pulls: []github.Pull{
		{Repo: "o/r", Number: 30, HeadRef: "feat/pr", Title: "Cap PR", CI: "SUCCESS", CIPassed: 2},
		{Repo: "o/r", Number: 31, HeadRef: "feat/pr", Title: "Crew PR", Draft: true},
		{Repo: "other/r2", Number: 31, HeadRef: "feat/r2", Title: "Other Repo PR"},
		{Repo: "o/r", Number: 40, HeadRef: "feat/remote", Title: "Remote PR"},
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
	if err := env.tasks.RecordPullState(ctx, "o/r", 33, "closed"); err != nil {
		t.Fatal(err)
	}

	if _, err := env.store.LocalDB().ExecContext(ctx, `INSERT INTO thread_requests(id, thread_id, kind, message_id, questions, created_at) VALUES ('req-1', 'crew-1', 'question', 'm-req', ?, '2000-01-01T00:00:00Z')`,
		`[{"question":"¿Confirmas?"}]`); err != nil {
		t.Fatal(err)
	}
	questionID, err := env.rt.AskAsync(ctx, "crew-1", []runtime.Question{{Question: "¿Qué formato prefieres?", Header: "Salida"}})
	if err != nil {
		t.Fatal(err)
	}
	if err := env.store.SetThreadState(ctx, "crew-1", "error", "el agente se detuvo"); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.LocalDB().ExecContext(ctx, `INSERT INTO thread_state(thread_id, node_id, status, error, updated_at) VALUES ('remote-1', 'remote-node', 'error', 'fallo remoto', '2027-01-02T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.LocalDB().ExecContext(ctx, `INSERT INTO thread_requests(id, thread_id, kind, message_id, questions, created_at) VALUES ('remote-req', 'remote-1', 'question', '', ?, '2000-01-01T00:00:00Z')`,
		`[{"question":"¿Remota?"}]`); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.LocalDB().ExecContext(ctx, `INSERT INTO thread_questions(id, thread_id, message_id, source, questions, state, created_at, updated_at) VALUES ('remote-ask', 'remote-1', 'remote-ask', 'mcp', ?, 'open', '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z')`,
		`[{"question":"¿Remota?"}]`); err != nil {
		t.Fatal(err)
	}

	overview := env.overview("cap-1")
	if len(overview.Crew) != 3 {
		t.Fatalf("expected 3 crew members, got %+v", overview.Crew)
	}
	var crewIDs []string
	for _, member := range overview.Crew {
		crewIDs = append(crewIDs, member.ID)
	}
	for _, want := range []string{"crew-1", "crew-2", "remote-1"} {
		if !slices.Contains(crewIDs, want) {
			t.Fatalf("missing crew member %s in %+v", want, crewIDs)
		}
	}
	if len(overview.Requests) != 2 {
		t.Fatalf("expected blocking and async requests only for local members, got %+v", overview.Requests)
	}
	if first := overview.Requests[0]; first.ThreadID != "crew-1" || first.Request.ID != "req-1" || len(first.Request.Questions) != 1 || first.Request.Questions[0].Question != "¿Confirmas?" {
		t.Fatalf("unexpected first request: %+v", first)
	}
	if second := overview.Requests[1]; second.ThreadID != "crew-1" || second.ThreadTitle != "crew-1" || second.Request.ID != questionID || second.Request.Kind != "question" || len(second.Request.Questions) != 1 || second.Request.Questions[0].Question != "¿Qué formato prefieres?" {
		t.Fatalf("unexpected second request: %+v", second)
	}
	if len(overview.Errors) != 2 {
		t.Fatalf("unexpected errors: %+v", overview.Errors)
	}
	errorsByThread := map[string]string{}
	for _, item := range overview.Errors {
		errorsByThread[item.ThreadID] = item.Text
	}
	if errorsByThread["crew-1"] != "el agente se detuvo" || errorsByThread["remote-1"] != "fallo remoto" {
		t.Fatalf("unexpected errors: %+v", overview.Errors)
	}

	if len(overview.Pulls) != 5 {
		t.Fatalf("expected 5 pulls, got %+v", overview.Pulls)
	}
	type prKey struct {
		repo   string
		number int
	}
	byKey := map[prKey]app.CardPull{}
	for _, pull := range overview.Pulls {
		byKey[prKey{pull.Repo, pull.Number}] = pull
	}
	if len(byKey) != 5 {
		t.Fatalf("expected composite keys for both repositories, got %+v", overview.Pulls)
	}
	if overview.Pulls[0].Repo != "o/r" || overview.Pulls[0].Number != 30 ||
		overview.Pulls[1].Repo != "o/r" || overview.Pulls[1].Number != 31 ||
		overview.Pulls[2].Repo != "o/r" || overview.Pulls[2].Number != 32 ||
		overview.Pulls[3].Repo != "o/r" || overview.Pulls[3].Number != 40 ||
		overview.Pulls[4].Repo != "other/r2" || overview.Pulls[4].Number != 31 {
		t.Fatalf("unexpected deterministic pull order: %+v", overview.Pulls)
	}
	if _, ok := byKey[prKey{"o/r", 33}]; ok {
		t.Fatal("pull of an outsider thread was included")
	}
	if p := byKey[prKey{"o/r", 30}]; p.Title != "Cap PR" || p.State != "open" || p.CI != "SUCCESS" || p.CIPassed != 2 || len(p.ThreadIDs) != 1 || p.ThreadIDs[0] != "cap-1" {
		t.Fatalf("unexpected pull o/r#30: %+v", p)
	}
	if p := byKey[prKey{"o/r", 31}]; p.State != "draft" || p.Title != "Crew PR" || len(p.ThreadIDs) != 2 || !slices.Contains(p.ThreadIDs, "crew-1") || !slices.Contains(p.ThreadIDs, "crew-2") {
		t.Fatalf("unexpected pull o/r#31: %+v", p)
	}
	if p := byKey[prKey{"o/r", 32}]; p.State != "merged" || len(p.ThreadIDs) != 1 || p.ThreadIDs[0] != "crew-2" {
		t.Fatalf("unexpected pull o/r#32: %+v", p)
	}
	if p := byKey[prKey{"o/r", 40}]; p.State != "open" || p.Title != "Remote PR" || len(p.ThreadIDs) != 1 || p.ThreadIDs[0] != "remote-1" {
		t.Fatalf("unexpected pull o/r#40: %+v", p)
	}
	if p := byKey[prKey{"other/r2", 31}]; p.State != "open" || p.Title != "Other Repo PR" || len(p.ThreadIDs) != 1 || p.ThreadIDs[0] != "crew-1" {
		t.Fatalf("unexpected pull other/r2#31: %+v", p)
	}
}
