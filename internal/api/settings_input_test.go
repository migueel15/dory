package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
)

func TestInputSettingsValidate(t *testing.T) {
	ok := InputSettings{Shortcuts: map[string]Chord{"palette": {Code: "KeyK", Ctrl: true}}}
	if err := ok.validate(); err != nil {
		t.Fatalf("valid chord rejected: %v", err)
	}
	for _, c := range []Chord{{Code: "Enter", Ctrl: true}, {Code: "KeyK"}} {
		bad := InputSettings{Shortcuts: map[string]Chord{"palette": c}}
		if bad.validate() == nil {
			t.Fatalf("chord %+v accepted", c)
		}
	}
}

func TestNormalizeSettingsInput(t *testing.T) {
	got := normalizeSettings(Settings{Input: &InputSettings{Dictation: DictationSettings{Model: "  nemo  "}}})
	if got.Input == nil {
		t.Fatal("a saved input must survive normalization")
	}
	if got.Input.Shortcuts == nil {
		t.Fatal("shortcuts must normalize to an object, not null")
	}
	if got.Input.Dictation.Model != "nemo" {
		t.Fatalf("dictation model = %q, want trimmed nemo", got.Input.Dictation.Model)
	}
	raw, err := json.Marshal(got.Input)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"shortcuts":{}`) {
		t.Fatalf("normalized input serialized as %s, want shortcuts {}", raw)
	}

	if normalizeSettings(Settings{}).Input != nil {
		t.Fatal("an unsaved input must stay nil for the first-use migration")
	}
	if normalizeSettings(Settings{Input: &InputSettings{Shortcuts: map[string]Chord{}}}).Input.Dictation.Model != "" {
		t.Fatal("an empty dictation model must stay empty")
	}
}

func settingsState(t *testing.T) *nodestate.Store {
	t.Helper()
	ctx := context.Background()
	db, err := localdb.Open(ctx, ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return nodestate.New(db)
}

func TestInputSettingsPersist(t *testing.T) {
	ctx := t.Context()
	store := settingsState(t)
	st := NewSettingsStore(store, Settings{})
	if st.Get().Input != nil {
		t.Fatal("input must be unset by default")
	}
	in := &InputSettings{Shortcuts: map[string]Chord{"dictation": {Code: "KeyE", Alt: true}}, Dictation: DictationSettings{Model: "m"}}
	if err := st.Set(Settings{Input: in}); err != nil {
		t.Fatal(err)
	}
	if got := NewSettingsStore(store, Settings{}).Get().Input; got == nil || got.Dictation.Model != "m" {
		t.Fatalf("not persisted: %+v", got)
	}
	if err := store.Put(ctx, nodestate.KeySettings, map[string]any{
		"archive_threads_on_finish": false,
		"input":                     in,
	}); err != nil {
		t.Fatal(err)
	}
	reloaded := NewSettingsStore(store, Settings{
		ArchiveThreadsOnFinish: true, Worktrees: WorktreeSettings{RemoveOnArchive: true},
	}).Get()
	if reloaded.ArchiveThreadsOnFinish || !reloaded.Worktrees.RemoveOnArchive {
		t.Fatalf("settings did not overlay defaults: %+v", reloaded)
	}
	got := reloaded.Input
	if got == nil || got.Dictation.Model != "m" || got.Shortcuts["dictation"].Code != "KeyE" {
		t.Fatalf("not persisted: %+v", got)
	}
}

func TestProjectsRootDefault(t *testing.T) {
	store := settingsState(t)
	st := NewSettingsStore(store, Settings{})
	if got := st.Get().Projects.Root; got != "~/repos" {
		t.Fatalf("default projects.root = %q, want ~/repos", got)
	}
	if got := st.ProjectSettings().Root; got != "~/repos" {
		t.Fatalf("ProjectSettings().Root = %q, want ~/repos", got)
	}
	var nilStore *SettingsStore
	if got := nilStore.Get().Projects.Root; got != "~/repos" {
		t.Fatalf("nil store projects.root = %q, want ~/repos", got)
	}
	if err := st.Set(Settings{Projects: ProjectSettings{Root: "/srv/repos"}}); err != nil {
		t.Fatal(err)
	}
	if got := NewSettingsStore(store, Settings{}).Get().Projects.Root; got != "/srv/repos" {
		t.Fatalf("persisted projects.root = %q, want /srv/repos", got)
	}
}

func TestWorktreeSettingsMigration(t *testing.T) {
	ctx := t.Context()
	store := settingsState(t)

	// Legacy settings with custom branch_naming and remove_worktree_on_archive=false.
	if err := store.Put(ctx, nodestate.KeySettings, map[string]any{
		"remove_worktree_on_archive": false,
		"worktrees": map[string]any{
			"branch_naming": "feat/<issue>-<slug>",
		},
	}); err != nil {
		t.Fatal(err)
	}
	got := NewSettingsStore(store, Settings{
		Worktrees: WorktreeSettings{SyncBase: true, BranchMode: "conventional", RemoveOnArchive: true, RemoveOnMerge: true},
	}).Get()
	if got.Worktrees.BranchMode != "custom" {
		t.Fatalf("migrated branch_mode = %q, want custom", got.Worktrees.BranchMode)
	}
	if got.Worktrees.RemoveOnArchive {
		t.Fatalf("migrated remove_on_archive = true, want false")
	}

	// Legacy settings with empty branch_naming migrate to conventional.
	if err := store.Put(ctx, nodestate.KeySettings, map[string]any{
		"worktrees": map[string]any{
			"branch_naming": "",
		},
	}); err != nil {
		t.Fatal(err)
	}
	got = NewSettingsStore(store, Settings{
		Worktrees: WorktreeSettings{SyncBase: true, BranchMode: "conventional", RemoveOnArchive: true, RemoveOnMerge: true},
	}).Get()
	if got.Worktrees.BranchMode != "conventional" {
		t.Fatalf("migrated empty branch_naming mode = %q, want conventional", got.Worktrees.BranchMode)
	}
}

func TestWatchPullsOnLinkSetting(t *testing.T) {
	var builtin *SettingsStore
	if builtin.Get().GitHub.WatchPullsOnLink {
		t.Fatal("watch_pulls_on_link must default to false")
	}
	var nilStore *SettingsStore
	if nilStore.Get().GitHub.WatchPullsOnLink {
		t.Fatal("watch_pulls_on_link must default to false without a store")
	}
	store := settingsState(t)
	st := NewSettingsStore(store, Settings{})
	if err := st.Set(Settings{GitHub: GitHubSettings{WatchPullsOnLink: true}}); err != nil {
		t.Fatal(err)
	}
	if got := NewSettingsStore(store, Settings{}).Get().GitHub.WatchPullsOnLink; !got {
		t.Fatal("watch_pulls_on_link was not persisted")
	}
	raw, err := json.Marshal(st.Get())
	if err != nil || !strings.Contains(string(raw), `"github":{"watch_pulls_on_link":true}`) {
		t.Fatalf("settings json = %s, %v", raw, err)
	}
	s, _ := newFinishServer(t, Settings{GitHub: GitHubSettings{WatchPullsOnLink: true}})
	mux := http.NewServeMux()
	s.mountSettings(mux)
	req := httptest.NewRequest(http.MethodGet, "/api/nodes/"+s.Node.ID+"/settings", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"watch_pulls_on_link":true`) {
		t.Fatalf("GET settings: %d %s", rec.Code, rec.Body)
	}
	req = httptest.NewRequest(http.MethodPut, "/api/nodes/"+s.Node.ID+"/settings", strings.NewReader(`{"github":{"watch_pulls_on_link":false}}`))
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"watch_pulls_on_link":false`) {
		t.Fatalf("PUT settings: %d %s", rec.Code, rec.Body)
	}
}
