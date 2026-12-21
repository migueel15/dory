package app

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/workspace"
)

type testProjectSettings struct{ root string }

func (s testProjectSettings) ProjectSettings() ProjectSettings { return ProjectSettings{Root: s.root} }

func openTestProjects(t *testing.T, root string) (*data.Store, *Projects) {
	t.Helper()
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	store, log := openAppStoreWithLog(t)
	return store, &Projects{Store: store, Settings: testProjectSettings{root: root}, Node: log.Node()}
}

func runGit(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(),
		"GIT_AUTHOR_NAME=Test",
		"GIT_AUTHOR_EMAIL=test@example.com",
		"GIT_COMMITTER_NAME=Test",
		"GIT_COMMITTER_EMAIL=test@example.com",
	)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

// initBareRemote creates a local bare git repository with one commit on main.
func initBareRemote(t *testing.T, name string) string {
	t.Helper()
	base := t.TempDir()
	bare := filepath.Join(base, name+".git")
	runGit(t, base, "init", "--bare", "--initial-branch=main", bare)
	seed := filepath.Join(base, "seed")
	runGit(t, base, "clone", bare, seed)
	if err := os.WriteFile(filepath.Join(seed, "README.md"), []byte("hi\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, seed, "add", "README.md")
	runGit(t, seed, "commit", "-m", "initial")
	runGit(t, seed, "push", "-u", "origin", "main")
	return bare
}

func TestSetTaskProject(t *testing.T) {
	ctx := t.Context()
	store, projects := openTestProjects(t, t.TempDir())
	p, err := store.Projects().Create(ctx, data.Project{Slug: "x", Name: "X"})
	if err != nil {
		t.Fatal(err)
	}
	task, err := store.Tasks().Create(ctx, data.Task{Title: "Suelta"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := projects.SetTaskProject(ctx, task.ID, "x")
	if err != nil || got.ProjectID == nil || *got.ProjectID != p.ID {
		t.Fatalf("link by slug: %+v, %v", got, err)
	}
	got, err = projects.SetTaskProject(ctx, task.ID, "")
	if err != nil || got.ProjectID != nil {
		t.Fatalf("unlink: %+v, %v", got, err)
	}
	if _, err = projects.SetTaskProject(ctx, task.ID, "nope"); err == nil {
		t.Fatal("unknown project accepted")
	}
}

func TestRegisterClonesIntoProjectsRoot(t *testing.T) {
	ctx := t.Context()
	root := filepath.Join(t.TempDir(), "repos")
	store, projects := openTestProjects(t, root)
	bare := initBareRemote(t, "mi-app")

	res, err := projects.Register(ctx, RegisterInput{RemoteURL: bare})
	if err != nil {
		t.Fatalf("register: %v", err)
	}
	wantPath := filepath.Join(root, "mi-app")
	if !res.Created || !res.Cloned {
		t.Fatalf("expected created=true cloned=true, got %+v", res)
	}
	if res.Path != wantPath {
		t.Fatalf("path = %q, want %q", res.Path, wantPath)
	}
	if res.Project.Name != "mi-app" || res.Project.Slug != "mi-app" {
		t.Fatalf("project = %+v", res.Project)
	}
	if res.Repository.DefaultBranch != "main" || res.Repository.RemoteURL != bare {
		t.Fatalf("repository = %+v", res.Repository)
	}
	if res.Environment != projects.Node {
		t.Fatalf("environment = %q, want %q", res.Environment, projects.Node)
	}
	if gotPath, err := store.RepositoryPath(ctx, res.Repository.ID); err != nil || gotPath != wantPath {
		t.Fatalf("stored path = %q (%v), want %q", gotPath, err, wantPath)
	}
	locs, err := store.RepositoryLocations().ListAll(ctx, data.Filter{})
	if err != nil || len(locs) != 1 || locs[0].Path != wantPath {
		t.Fatalf("repository locations = %+v (%v)", locs, err)
	}
}

func TestRegisterExistingCheckoutWithoutCloning(t *testing.T) {
	ctx := t.Context()
	_, projects := openTestProjects(t, t.TempDir())
	bare := initBareRemote(t, "existing-repo")
	checkout := filepath.Join(t.TempDir(), "existing-repo")
	runGit(t, filepath.Dir(checkout), "clone", bare, checkout)

	res, err := projects.Register(ctx, RegisterInput{Path: checkout})
	if err != nil {
		t.Fatalf("register existing: %v", err)
	}
	if !res.Created || res.Cloned {
		t.Fatalf("expected created=true cloned=false, got %+v", res)
	}
	if res.Path != checkout || res.Repository.RemoteURL != bare {
		t.Fatalf("unexpected result: %+v", res)
	}
}

func TestRegisterExistingProjectReused(t *testing.T) {
	ctx := t.Context()
	root := filepath.Join(t.TempDir(), "repos")
	_, projects := openTestProjects(t, root)
	bare := initBareRemote(t, "shared-repo")

	first, err := projects.Register(ctx, RegisterInput{RemoteURL: bare})
	if err != nil {
		t.Fatalf("first register: %v", err)
	}
	second, err := projects.Register(ctx, RegisterInput{RemoteURL: bare})
	if err != nil {
		t.Fatalf("second register: %v", err)
	}
	if second.Created || second.Cloned {
		t.Fatalf("expected created=false cloned=false, got %+v", second)
	}
	if second.Project.ID != first.Project.ID || second.Repository.ID != first.Repository.ID {
		t.Fatalf("ids changed: first=%+v second=%+v", first, second)
	}
}

func TestRegisterOriginConflict(t *testing.T) {
	ctx := t.Context()
	_, projects := openTestProjects(t, t.TempDir())
	bareA := initBareRemote(t, "repo-a")
	bareB := initBareRemote(t, "repo-b")
	checkout := filepath.Join(t.TempDir(), "repo-a")
	runGit(t, filepath.Dir(checkout), "clone", bareA, checkout)

	_, err := projects.Register(ctx, RegisterInput{Path: checkout, RemoteURL: bareB})
	if apperr.CodeOf(err) != apperr.Conflict {
		t.Fatalf("expected Conflict, got %v", err)
	}
}

func TestRegisterNonEmptyNonGitInvalid(t *testing.T) {
	ctx := t.Context()
	_, projects := openTestProjects(t, t.TempDir())
	bare := initBareRemote(t, "repo")
	dir := filepath.Join(t.TempDir(), "not-git")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "file.txt"), []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}

	_, err := projects.Register(ctx, RegisterInput{Path: dir, RemoteURL: bare})
	if apperr.CodeOf(err) != apperr.Invalid {
		t.Fatalf("expected Invalid, got %v", err)
	}
}

func TestRegisterFailedCloneCleanup(t *testing.T) {
	ctx := t.Context()
	_, projects := openTestProjects(t, t.TempDir())
	missingRemote := filepath.Join(t.TempDir(), "does-not-exist.git")

	newDir := filepath.Join(t.TempDir(), "fresh")
	if _, err := projects.Register(ctx, RegisterInput{Path: newDir, RemoteURL: missingRemote}); err == nil {
		t.Fatal("expected clone failure")
	}
	if _, err := os.Stat(newDir); !os.IsNotExist(err) {
		t.Fatalf("failed clone left newly created dir behind: %v", err)
	}

	emptyDir := filepath.Join(t.TempDir(), "existing-empty")
	if err := os.MkdirAll(emptyDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := projects.Register(ctx, RegisterInput{Path: emptyDir, RemoteURL: missingRemote}); err == nil {
		t.Fatal("expected clone failure into empty dir")
	}
	if _, err := os.Stat(emptyDir); err != nil {
		t.Fatalf("failed clone deleted pre-existing empty dir: %v", err)
	}
}

func TestNormalizeRemote(t *testing.T) {
	cases := map[string]string{
		"owner/repo":                 "https://github.com/owner/repo.git",
		"  owner/repo  ":             "https://github.com/owner/repo.git",
		"owner/repo.git":             "https://github.com/owner/repo.git",
		"https://github.com/a/b.git": "https://github.com/a/b.git",
		"git@github.com:a/b.git":     "git@github.com:a/b.git",
		"/home/me/repos/local":       "/home/me/repos/local",
		"~/repos/local":              "~/repos/local",
		"just-a-name":                "just-a-name",
		"owner/":                     "owner/",
		"/repo":                      "/repo",
		"owner/repo/extra":           "owner/repo/extra",
		"owner/re po":                "owner/re po",
	}
	for in, want := range cases {
		if got := normalizeRemote(in); got != want {
			t.Errorf("normalizeRemote(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSlugifyAndDefaultName(t *testing.T) {
	cases := map[string]string{
		"Dory":                 "dory",
		"Mi Proyecto Ágil":     "mi-proyecto-agil",
		"  Café & Niño (v2)! ": "cafe-nino-v2",
		"hello---world":        "hello-world",
		"A\u0301rbol":          "arbol",
	}
	for in, want := range cases {
		if got := slugify(in); got != want {
			t.Errorf("slugify(%q) = %q, want %q", in, got, want)
		}
	}

	ctx := t.Context()
	_, projects := openTestProjects(t, filepath.Join(t.TempDir(), "repos"))
	bare := initBareRemote(t, "Mi_Repo")

	res, err := projects.Register(ctx, RegisterInput{RemoteURL: bare, Name: "Mi Proyecto Ágil"})
	if err != nil {
		t.Fatalf("register: %v", err)
	}
	if res.Project.Name != "Mi Proyecto Ágil" || res.Project.Slug != "mi-proyecto-agil" {
		t.Fatalf("got %+v", res.Project)
	}
}

func TestFolderProjectsAndWorktrees(t *testing.T) {
	ctx := t.Context()
	store, projects := openTestProjects(t, t.TempDir())
	root := t.TempDir()
	register := func(dir string) RegisterResult {
		t.Helper()
		res, err := projects.Register(ctx, RegisterInput{Path: dir})
		if err != nil || res.Path != dir {
			t.Fatalf("register %s: %+v %v", dir, res, err)
		}
		return res
	}
	parent := register(root)
	if !parent.Created || register(root).Created {
		t.Fatal("empty folder should be registered once")
	}
	threads := Threads{Store: store, Runtime: &testRuntime{}, Workspace: workspace.Git{}, DataDir: t.TempDir()}
	plain, err := threads.prepareFolder(ctx, &data.Thread{}, CreateThread{}, root, ThreadSettings{DefaultWorkspace: "worktree"})
	if err != nil || plain.dir != root || plain.added {
		t.Fatalf("plain folder: %+v %v", plain, err)
	}
	runGit(t, root, "init", "-b", "main")
	runGit(t, root, "remote", "add", "origin", "https://example.org/universidad.git")
	for _, name := range []string{"IOT", "IA"} {
		dir := filepath.Join(root, name)
		if err := os.Mkdir(dir, 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "notes"), []byte(name), 0644); err != nil {
			t.Fatal(err)
		}
	}
	runGit(t, root, "add", ".")
	runGit(t, root, "commit", "-m", "initial")
	dir := filepath.Join(root, "IOT")
	iot, ia := register(dir), register(filepath.Join(root, "IA"))
	if iot.Project.ID == ia.Project.ID || iot.Project.ID == parent.Project.ID || register(dir).Project.ID != iot.Project.ID {
		t.Fatal("subfolders must retain their identities")
	}
	_, got, err := projects.Checkout(ctx, iot.Project.ID)
	if err != nil || got != dir {
		t.Fatalf("checkout %q: %v", got, err)
	}
	all, err := projects.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	found, err := projects.Find(ctx, all, FindInput{Path: filepath.Join(dir, "notes")})
	if err != nil || found == nil || found.ID != iot.Project.ID {
		t.Fatalf("project match %+v: %v", found, err)
	}
	thread := data.Thread{ID: "test-folder", ProjectID: &iot.Project.ID, Branch: "feature"}
	yes := true
	in := CreateThread{}
	in.Worktree = &yes
	wt, err := threads.prepareFolder(ctx, &thread, in, dir, ThreadSettings{})
	if err != nil {
		t.Fatal(err)
	}
	if wt.dir != filepath.Join(wt.root, "IOT") {
		t.Fatalf("unexpected working folder %+v", wt)
	}
	if err := threads.undoWorkspace(ctx, wt); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(wt.root); !os.IsNotExist(err) {
		t.Fatal("worktree was not removed")
	}
}

func TestRegisterArchivedRepositoryRequiresConfirmation(t *testing.T) {
	for _, mode := range []string{"local", "clone"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			store, projects := openTestProjects(t, filepath.Join(t.TempDir(), "repos"))
			remote := initBareRemote(t, "archived")
			first, err := projects.Register(ctx, RegisterInput{RemoteURL: remote})
			if err != nil {
				t.Fatal(err)
			}
			id := first.Project.ID
			if err := store.Projects().Archive(ctx, id); err != nil {
				t.Fatal(err)
			}
			in := RegisterInput{Path: first.Path}
			if mode == "clone" {
				if err := os.RemoveAll(first.Path); err != nil {
					t.Fatal(err)
				}
				in.RemoteURL = remote
			}
			_, err = projects.Register(ctx, in)
			conflict, ok := err.(*apperr.Error)
			if !ok || apperr.CodeOf(err) != apperr.Conflict || conflict.Params["reason"] != "project_archived" || conflict.Params["project_id"] != id {
				t.Fatalf("expected restore prompt for %s, got %v", id, err)
			}
			if _, err := store.Projects().Get(ctx, id); err == nil {
				t.Fatal("restored without confirmation")
			}
			if mode == "clone" {
				if _, err := os.Stat(first.Path); !os.IsNotExist(err) {
					t.Fatal("cloned before confirmation")
				}
			}
			in.RestoreProjectID = id
			res, err := projects.Register(ctx, in)
			if err != nil {
				t.Fatal(err)
			}
			if res.Project.ID != id || res.Created || res.Cloned != (mode == "clone") {
				t.Fatalf("unexpected restoration: %+v", res)
			}
			if _, err := store.Projects().Get(ctx, id); err != nil {
				t.Fatal(err)
			}
		})
	}
}
