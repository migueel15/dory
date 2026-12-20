package mcp

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/api"
	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/runtime"
)

type fakeCatalogProvider struct {
	status runtime.Status
}

func (p fakeCatalogProvider) Info() harness.Info {
	return harness.Info{ID: p.status.ID, Driver: p.status.Driver, Name: p.status.Name}
}

func (p fakeCatalogProvider) Detect(context.Context) harness.Status { return p.status }

func (p fakeCatalogProvider) Start(context.Context, harness.Turn) (harness.Session, error) {
	return nil, errors.New("test provider does not start turns")
}

type phase3Env struct {
	db    *sql.DB
	store *data.Store
	state *nodestate.Store
	dir   string
	node  string
}

func newPhase3Env(t *testing.T) *phase3Env {
	t.Helper()
	ctx := t.Context()
	dir := t.TempDir()
	db, err := localdb.Open(ctx, filepath.Join(dir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	lg, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	return &phase3Env{
		db:    db,
		store: data.New(db, lg),
		state: nodestate.New(db),
		dir:   dir,
		node:  lg.Node(),
	}
}

func (e *phase3Env) runtime(t *testing.T, providers ...fakeCatalogProvider) *runtime.Manager {
	t.Helper()
	drivers := make([]runtime.Provider, 0, len(providers))
	for _, p := range providers {
		drivers = append(drivers, p)
	}
	return runtime.NewManager(e.db, e.store, e.node, e.dir, e.state, nil, drivers...)
}

func assertCompact(t *testing.T, raw string) {
	t.Helper()
	var value any
	if err := json.Unmarshal([]byte(raw), &value); err != nil {
		t.Fatalf("invalid JSON %q: %v", raw, err)
	}
	var walk func(any, string)
	walk = func(v any, path string) {
		switch v := v.(type) {
		case map[string]any:
			for k, field := range v {
				if field == nil || field == "" {
					t.Errorf("empty field %s.%s in %s", path, k, raw)
				}
				walk(field, path+"."+k)
			}
		case []any:
			for i, field := range v {
				walk(field, fmt.Sprintf("%s[%d]", path, i))
			}
		}
	}
	walk(value, "$")
}

func TestListModelsQueryFavoritesAndLimit(t *testing.T) {
	ctx := t.Context()
	env := newPhase3Env(t)
	rt := env.runtime(t,
		fakeCatalogProvider{status: runtime.Status{
			ID: "claude", Name: "Claude Code", Installed: true, Enabled: true, LoggedIn: true,
			Models: []harness.Model{
				{Slug: "haiku-4.5", Name: "Haiku 4.5", Efforts: []string{"low", "high"}},
				{Slug: "sonnet-5.5", Name: "Sonnet 5.5"},
			},
		}},
		fakeCatalogProvider{status: runtime.Status{
			ID: "codex", Name: "Codex", Installed: true, Enabled: true,
			Models: []harness.Model{
				{Slug: "astra-6-3", Name: "Astra 6.3", Efforts: []string{"high"}},
				{Slug: "neon-4", Name: "Neon 4"},
			},
		}},
	)
	if _, err := env.store.SetFavoriteModels(ctx, []data.FavoriteModel{
		{Provider: "claude", Model: "haiku-4.5"},
		{Provider: "codex", Model: "astra-6-3"},
	}); err != nil {
		t.Fatal(err)
	}
	call := agentCaller(t, &Deps{Store: env.store, Runtime: rt}, "th-1")

	text, failed := call("list_models", map[string]any{"query": "HAIKU"})
	if failed {
		t.Fatal(text)
	}
	assertCompact(t, text)
	var providers []struct {
		Provider string `json:"provider"`
		Models   []struct {
			Slug     string `json:"slug"`
			Favorite bool   `json:"favorite"`
		} `json:"models"`
	}
	if err := json.Unmarshal([]byte(text), &providers); err != nil {
		t.Fatal(err)
	}
	if len(providers) != 1 || providers[0].Provider != "claude" || len(providers[0].Models) != 1 ||
		providers[0].Models[0].Slug != "haiku-4.5" || !providers[0].Models[0].Favorite {
		t.Fatalf("query haiku = %s", text)
	}

	text, failed = call("list_models", map[string]any{"favorites_only": true})
	if failed {
		t.Fatal(text)
	}
	assertCompact(t, text)
	providers = nil
	if err := json.Unmarshal([]byte(text), &providers); err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, p := range providers {
		for _, m := range p.Models {
			got[p.Provider] = m.Slug
		}
	}
	if len(got) != 2 || got["claude"] != "haiku-4.5" || got["codex"] != "astra-6-3" {
		t.Fatalf("favorites_only = %s", text)
	}

	text, failed = call("list_models", map[string]any{"provider": "codex", "limit": 1})
	if failed {
		t.Fatal(text)
	}
	var limited []struct {
		Models    []map[string]any `json:"models"`
		Truncated bool             `json:"truncated"`
		More      int              `json:"more"`
	}
	if err := json.Unmarshal([]byte(text), &limited); err != nil {
		t.Fatal(err)
	}
	if len(limited) != 1 || len(limited[0].Models) != 1 || !limited[0].Truncated || limited[0].More != 1 {
		t.Fatalf("limit = %s", text)
	}
}

func TestListModelsLimitPerProvider(t *testing.T) {
	env := newPhase3Env(t)
	rt := env.runtime(t,
		fakeCatalogProvider{status: runtime.Status{
			ID: "claude", Name: "Claude Code", Installed: true, Enabled: true,
			Models: []harness.Model{{Slug: "haiku-4.5"}, {Slug: "sonnet-5.5"}, {Slug: "opus-4"}},
		}},
		fakeCatalogProvider{status: runtime.Status{
			ID: "codex", Name: "Codex", Installed: true, Enabled: true,
			Models: []harness.Model{{Slug: "astra-6-3"}, {Slug: "neon-4"}, {Slug: "nova-2"}},
		}},
	)
	call := agentCaller(t, &Deps{Store: env.store, Runtime: rt}, "th-1")
	text, failed := call("list_models", map[string]any{"limit": 2})
	if failed {
		t.Fatal(text)
	}
	var providers []struct {
		Provider  string `json:"provider"`
		Models    []any  `json:"models"`
		Truncated bool   `json:"truncated"`
		More      int    `json:"more"`
	}
	if err := json.Unmarshal([]byte(text), &providers); err != nil {
		t.Fatal(err)
	}
	if len(providers) != 2 {
		t.Fatalf("limit per provider = %s", text)
	}
	got := map[string]struct {
		models    int
		truncated bool
		more      int
	}{}
	for _, p := range providers {
		got[p.Provider] = struct {
			models    int
			truncated bool
			more      int
		}{len(p.Models), p.Truncated, p.More}
	}
	for _, id := range []string{"claude", "codex"} {
		if g := got[id]; g.models != 2 || !g.truncated || g.more != 1 {
			t.Fatalf("provider %s = %+v in %s", id, g, text)
		}
	}
}

func TestThreadInputRemoteEnvironmentSkipsLocalCatalog(t *testing.T) {
	ctx := t.Context()
	env := newPhase3Env(t)
	rt := env.runtime(t,
		fakeCatalogProvider{status: runtime.Status{
			ID: "local", Name: "Local", Installed: true, Enabled: true,
			Models: []harness.Model{{Slug: "local-model", Name: "Local Model"}},
		}},
	)
	deps := &Deps{
		Store:   env.store,
		Runtime: rt,
		Node:    Node{ID: env.node, Name: "local"},
		Peers:   fakePeers{{ID: "remote-node", Name: "remote", Connected: true}},
	}
	req, err := threadInput(ctx, deps, newThreadInput{
		Provider:    "remote-provider",
		Model:       "remote-only-model",
		Environment: "remote",
	}, env.node, nil, "local")
	if err != nil {
		t.Fatal(err)
	}
	if req.Node != "remote-node" || req.Provider != "remote-provider" || req.Model != "remote-only-model" {
		t.Fatalf("threadInput = %+v", req)
	}
}

func TestSubagentSpawnResolvesFuzzyModelByFavorite(t *testing.T) {
	ctx := t.Context()
	env := newPhase3Env(t)
	rt := env.runtime(t,
		fakeCatalogProvider{status: runtime.Status{
			ID: "cur", Name: "Current", Installed: true, Enabled: true,
			Models: []harness.Model{{Slug: "cur-model", Name: "Cur Model"}},
		}},
		fakeCatalogProvider{status: runtime.Status{
			ID: "fav", Name: "Favorite", Installed: true, Enabled: true,
			Models: []harness.Model{{Slug: "astra-6-3", Name: "Astra 6.3", Efforts: []string{"high"}}},
		}},
		fakeCatalogProvider{status: runtime.Status{
			ID: "other", Name: "Other", Installed: true, Enabled: true,
			Models: []harness.Model{{Slug: "astra-6-3", Name: "Astra 6.3", Efforts: []string{"high"}}},
		}},
	)
	if _, err := env.store.SetFavoriteModels(ctx, []data.FavoriteModel{{Provider: "fav", Model: "astra-6-3"}}); err != nil {
		t.Fatal(err)
	}
	parent, err := env.store.Threads().Create(ctx, data.Thread{
		Title: "Parent", NodeID: env.node, Provider: "cur", Model: "cur-model", Mode: "chat", Status: "idle",
	})
	if err != nil {
		t.Fatal(err)
	}
	settings := api.NewSettingsStore(env.state, api.Settings{})
	threads := &app.Threads{Store: env.store, Runtime: rt, Settings: settings, Node: env.node, DataDir: env.dir}
	deps := &Deps{Store: env.store, Runtime: rt, Node: Node{ID: env.node, Name: "local"}, Threads: threads}
	call := agentCaller(t, deps, parent.ID)

	text, failed := call("subagent_spawn", map[string]any{"prompt": "Revisa el estado", "model": "Astra 6.3", "effort": "high"})
	if failed {
		t.Fatal(text)
	}
	var out struct {
		ThreadID string `json:"thread_id"`
		Provider string `json:"provider"`
		Model    string `json:"model"`
		Effort   string `json:"effort"`
	}
	if err := json.Unmarshal([]byte(text), &out); err != nil {
		t.Fatal(err)
	}
	if out.Provider != "fav" || out.Model != "astra-6-3" || out.Effort != "high" {
		t.Fatalf("subagent_spawn = %+v (%s)", out, text)
	}
	child, err := env.store.Threads().Get(ctx, out.ThreadID)
	if err != nil {
		t.Fatal(err)
	}
	if child.Provider != "fav" || child.Model != "astra-6-3" || child.Effort != "high" {
		t.Fatalf("stored child = %+v", child)
	}
	// The child's initial turn fails on the fake driver; let that finish
	// before the test database is closed.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if current, err := env.store.Threads().Get(ctx, child.ID); err != nil || current.Status != "working" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestListToolsTruncateAndCompact(t *testing.T) {
	ctx := t.Context()
	env := newPhase3Env(t)
	rt := env.runtime(t)
	for _, title := range []string{"Uno", "Dos", "Tres"} {
		if _, err := env.store.Threads().Create(ctx, data.Thread{
			Title: title, NodeID: env.node, Provider: "test", Model: "m", Status: "idle",
		}); err != nil {
			t.Fatal(err)
		}
	}
	call := agentCaller(t, &Deps{Store: env.store, Runtime: rt, Node: Node{ID: env.node, Name: "local"}}, "th-read")

	text, failed := call("list_threads", map[string]any{"limit": 2})
	if failed {
		t.Fatal(text)
	}
	assertCompact(t, text)
	var threadPage struct {
		Threads   []map[string]any `json:"threads"`
		Truncated bool             `json:"truncated"`
		More      int              `json:"more"`
	}
	if err := json.Unmarshal([]byte(text), &threadPage); err != nil {
		t.Fatal(err)
	}
	if len(threadPage.Threads) != 2 || !threadPage.Truncated || threadPage.More != 1 {
		t.Fatalf("list_threads = %s", text)
	}

	tasks := &app.Tasks{Store: env.store, Node: env.node}
	for _, title := range []string{"T1", "T2", "T3"} {
		if _, err := env.store.Tasks().Create(ctx, data.Task{Title: title}); err != nil {
			t.Fatal(err)
		}
	}
	callTasks := agentCaller(t, &Deps{Store: env.store, Runtime: rt, Node: Node{ID: env.node, Name: "local"}, Tasks: tasks}, "th-read")
	text, failed = callTasks("list_tasks", map[string]any{"limit": 2})
	if failed {
		t.Fatal(text)
	}
	assertCompact(t, text)
	var taskPage struct {
		Tasks     []map[string]any `json:"tasks"`
		Truncated bool             `json:"truncated"`
		More      int              `json:"more"`
	}
	if err := json.Unmarshal([]byte(text), &taskPage); err != nil {
		t.Fatal(err)
	}
	if len(taskPage.Tasks) != 2 || !taskPage.Truncated || taskPage.More != 1 {
		t.Fatalf("list_tasks = %s", text)
	}

	artifacts := &app.Artifacts{Store: env.store}
	for _, title := range []string{"A1", "A2", "A3"} {
		if _, err := artifacts.Create(ctx, app.NewArtifact{Title: title, Body: "cuerpo", Author: "user"}); err != nil {
			t.Fatal(err)
		}
	}
	callArtifacts := agentCaller(t, &Deps{Store: env.store, Artifacts: artifacts}, "th-read")
	text, failed = callArtifacts("artifact_list", map[string]any{"limit": 2})
	if failed {
		t.Fatal(text)
	}
	assertCompact(t, text)
	var artifactPage struct {
		Artifacts []map[string]any `json:"artifacts"`
		Truncated bool             `json:"truncated"`
		More      int              `json:"more"`
	}
	if err := json.Unmarshal([]byte(text), &artifactPage); err != nil {
		t.Fatal(err)
	}
	if len(artifactPage.Artifacts) != 2 || !artifactPage.Truncated || artifactPage.More != 1 {
		t.Fatalf("artifact_list = %s", text)
	}
	if strings.Contains(text, `"project_id":null`) || strings.Contains(text, `"archived_at":null`) {
		t.Fatalf("artifact_list kept null fields: %s", text)
	}
}
