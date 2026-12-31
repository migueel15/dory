package mcp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/api"
	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/devices"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/mesh/peerapi"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/runtime"
)

func TestThreadControlTools(t *testing.T) {
	tools := toolsOf(t, build(&Deps{Devices: devices.NewManager()}, false, true))
	for _, n := range []string{"list_models", "list_threads", "get_thread", "thread_configure", "thread_send", "thread_stop", "subagent_spawn", "thread_create", "list_environments", "subagent_status", "subagent_cancel", "thread_archive", "thread_migrate"} {
		if tools[n] == nil {
			t.Errorf("missing %s", n)
		}
	}
	if !strings.Contains(tools["thread_create"].Description, "Not for subagents") || !strings.Contains(tools["subagent_spawn"].Description, "Not for an independent chat") {
		t.Error("thread_create and subagent_spawn do not say which one to use")
	}
	if !strings.Contains(tools["thread_configure"].Description, "continue_with") {
		t.Error("thread_configure does not explain continue_with")
	}
}

func TestTargetDefaultsToCaller(t *testing.T) {
	ctx := context.WithValue(context.Background(), threadKey{}, "self")
	if id, _ := target(ctx, ""); id != "self" {
		t.Fatalf("default target %q", id)
	}
	if id, _ := target(ctx, "other"); id != "other" {
		t.Fatalf("explicit target %q", id)
	}
	if _, err := target(context.Background(), ""); err == nil {
		t.Fatal("no thread accepted")
	}
}

func TestFindProjectAndEnvironment(t *testing.T) {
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
	p, err := store.Projects().Create(ctx, data.Project{Slug: "dory", Name: "Dory"})
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{p.ID, "dory", "DORY"} {
		if got, err := findProjectByName(ctx, store, name); err != nil || got.ID != p.ID {
			t.Fatalf("project %q: %+v %v", name, got, err)
		}
	}
	if _, err := findProjectByName(ctx, store, "nope"); err == nil {
		t.Fatal("unknown project accepted")
	}
	s := &Deps{Node: Node{ID: "n1", Name: "Portátil"}}
	for _, name := range []string{"", "local", "n1", "portátil"} {
		if got, err := findEnvironment(ctx, s, name); err != nil || got != "n1" {
			t.Fatalf("environment %q: %q %v", name, got, err)
		}
	}
	if _, err := findEnvironment(ctx, s, "servidor"); err == nil {
		t.Fatal("unknown environment accepted")
	}
}

type selectionProvider struct{ runtime.Provider }

func (selectionProvider) Info() harness.Info { return harness.Info{ID: "test"} }

func (selectionProvider) Detect(context.Context) runtime.Status {
	return runtime.Status{ID: "test", Installed: true, Models: []runtime.Model{{Slug: "model", Name: "Test Model", Efforts: []string{"high"}}}}
}

func TestAPIAndMCPUseSameThreadSelection(t *testing.T) {
	ctx := t.Context()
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
	store := data.New(db, log)
	state := nodestate.New(db)
	rt := runtime.NewManager(db, store, log.Node(), dir, state, nil, selectionProvider{})
	settings := api.NewSettingsStore(state, api.Settings{})
	threads := &app.Threads{Store: store, Runtime: rt, Settings: settings, Node: log.Node(), DataDir: dir}
	s := &api.Server{Store: store, Runtime: rt, Node: api.Node{ID: log.Node()}, Settings: settings, Threads: threads}
	mux := http.NewServeMux()
	s.Register(mux)
	deps := &Deps{Store: store, Runtime: rt, Node: Node{ID: log.Node()}, Threads: threads}

	const selection = `{"provider":"test","model":"Test Model","effort":"HIGH"}`
	httpResponse := httptest.NewRecorder()
	mux.ServeHTTP(httpResponse, httptest.NewRequestWithContext(ctx, "POST", "/api/nodes/local/threads", strings.NewReader(selection)))
	var web peerapi.CreateThreadResponse
	if httpResponse.Code != http.StatusOK || json.Unmarshal(httpResponse.Body.Bytes(), &web) != nil || web.Thread == nil {
		t.Fatalf("API response %d: %s", httpResponse.Code, httpResponse.Body)
	}

	text, failed := agentCaller(t, deps, web.ThreadID)("thread_create", json.RawMessage(selection))
	if failed {
		t.Fatal(text)
	}
	var created peerapi.CreateThreadResponse
	if err := json.Unmarshal([]byte(text), &created); err != nil {
		t.Fatal(err)
	}
	got, err := store.Threads().Get(ctx, created.ThreadID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Provider != web.Thread.Provider || got.Model != web.Thread.Model || got.Effort != web.Thread.Effort || got.Model != "model" || got.Effort != "high" {
		t.Fatalf("MCP selection %+v, API selection %+v", got, *web.Thread)
	}
}

func TestMatchModelScoreFuzzyVersions(t *testing.T) {
	md := harness.Model{Slug: "opencode-go/deepseek-v4.1-flash", Name: "DeepSeek v4.1 Flash"}
	for _, tc := range []struct {
		query string
		want  int
	}{
		{query: "opencode-go/deepseek-v4.1-flash", want: 0},
		{query: "DeepSeek v4.1 Flash", want: 0},
		{query: "DeepSeek 4.1 Flash", want: 1},
		{query: "deepseek-4.1-flash", want: 1},
		{query: "deepseek V4.1 flash", want: 0},
		{query: "4.1 flash", want: 2},
		{query: "sonnet 4.5", want: -1},
	} {
		if got := matchModelScore(md, tc.query); got != tc.want {
			t.Errorf("matchModelScore(%q) = %d, want %d", tc.query, got, tc.want)
		}
	}
}
