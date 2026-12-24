package app

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/mesh/peerapi"
	"github.com/migueel15/dory/internal/workspace"
)

type recordedNotice struct {
	kind, subject, body string
}

type captureNotices struct {
	items []recordedNotice
}

func (c *captureNotices) Emit(_ context.Context, kind, subject, _, body, _ string) {
	c.items = append(c.items, recordedNotice{kind: kind, subject: subject, body: body})
}

type syncTestWorkspace struct {
	*testWorkspace
	lastSyncBase bool
	result       workspace.WorktreeResult
	err          error
}

func (w *syncTestWorkspace) AddWorktree(_ context.Context, _, dir, _, _ string, syncBase bool) (workspace.WorktreeResult, error) {
	w.lastSyncBase = syncBase
	w.added = dir
	if w.err != nil {
		return workspace.WorktreeResult{}, w.err
	}
	return w.result, nil
}

func TestCreateAttachmentThreadSyncFailedAndSkipSync(t *testing.T) {
	ctx := context.Background()
	w := &syncTestWorkspace{
		testWorkspace: &testWorkspace{},
		err:           apperr.New(apperr.SyncFailed, "fetch failed").With("branch", "main").With("detail", "offline"),
	}
	r := &testRuntime{}
	s := Threads{
		Store:     testStore{},
		Runtime:   r,
		Workspace: w,
		Settings:  testSettings{ThreadSettings{DefaultWorkspace: "worktree", SyncBase: true, DefaultModel: ModelChoice{"p", "m", ""}}},
		Node:      "n1",
		DataDir:   t.TempDir(),
	}
	wt := true
	// Empty text (attachment flow): synchronous worktree creation fails with sync_failed and does NOT register thread.
	_, err := s.Create(ctx, CreateThread{
		CreateThreadRequest: peerapi.CreateThreadRequest{
			RepositoryID: "r1",
			Worktree:     &wt,
		},
	})
	if apperr.CodeOf(err) != apperr.SyncFailed {
		t.Fatalf("code = %q (err=%v), want sync_failed", apperr.CodeOf(err), err)
	}
	if len(r.saved) != 0 {
		t.Fatalf("thread should not be registered on sync_failed, got %+v", r.saved)
	}

	// Retry with SkipSync=true succeeds and passes syncBase=false.
	w.err = nil
	w.result = workspace.WorktreeResult{CreatedBranch: true}
	th, err := s.Create(ctx, CreateThread{
		CreateThreadRequest: peerapi.CreateThreadRequest{
			RepositoryID: "r1",
			Worktree:     &wt,
			SkipSync:     true,
		},
	})
	if err != nil {
		t.Fatalf("Create with SkipSync: %v", err)
	}
	if th.ID == "" {
		t.Fatalf("expected registered thread")
	}
	if w.lastSyncBase {
		t.Fatalf("expected syncBase=false when SkipSync=true")
	}
}

func TestCreateDivergedBaseEmitsNotice(t *testing.T) {
	ctx := context.Background()
	notices := &captureNotices{}
	w := &syncTestWorkspace{
		testWorkspace: &testWorkspace{},
		result:        workspace.WorktreeResult{CreatedBranch: true, DivergedBase: "main"},
	}
	r := &testRuntime{}
	s := Threads{
		Store:     testStore{},
		Runtime:   r,
		Workspace: w,
		Settings:  testSettings{ThreadSettings{DefaultWorkspace: "worktree", SyncBase: true, DefaultModel: ModelChoice{"p", "m", ""}}},
		Node:      "n1",
		DataDir:   t.TempDir(),
		Notices:   notices,
	}
	wt := true
	_, err := s.Create(ctx, CreateThread{
		CreateThreadRequest: peerapi.CreateThreadRequest{
			RepositoryID: "r1",
			Worktree:     &wt,
		},
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if len(notices.items) != 1 || notices.items[0].kind != "branch.not_synced" {
		t.Fatalf("notices = %+v, want 1 branch.not_synced", notices.items)
	}
}

type repoPathStore struct {
	testStore
	repoPath string
}

func (s repoPathStore) ProjectRepository(context.Context, string) (string, error) { return "r1", nil }
func (s repoPathStore) RepositoryPath(context.Context, string) (string, error)    { return s.repoPath, nil }

func TestRecoverWorkspaceOnUnarchiveRemoteUnreachableReturnsSyncFailed(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	repo := filepath.Join(tmp, "repo")
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"init", "-b", "main"},
		{"config", "user.email", "test@example.com"},
		{"config", "user.name", "Test"},
	} {
		if out, err := workspace.Run(ctx, repo, args...); err != nil {
			t.Fatalf("git %v: %v (%s)", args, err, out)
		}
	}
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"add", "."},
		{"commit", "-m", "init"},
		{"remote", "add", "origin", "https://127.0.0.1:1/nonexistent.git"},
	} {
		if out, err := workspace.Run(ctx, repo, args...); err != nil {
			t.Fatalf("git %v: %v (%s)", args, err, out)
		}
	}

	projID := "p1"
	s := Threads{
		Store:     repoPathStore{testStore: testStore{}, repoPath: repo},
		Runtime:   &testRuntime{dir: filepath.Join(tmp, "missing-wt")},
		Workspace: workspace.Git{},
		Settings:  testSettings{ThreadSettings{SyncBase: true}},
		Node:      "n1",
		DataDir:   tmp,
	}
	_, err := s.recoverWorkspaceOnUnarchive(ctx, data.Thread{
		ID:        "t1",
		NodeID:    "n1",
		ProjectID: &projID,
		Branch:    "feat/remote-only",
		Mode:      "code",
	})
	if apperr.CodeOf(err) != apperr.SyncFailed {
		t.Fatalf("code = %q (err=%v), want sync_failed", apperr.CodeOf(err), err)
	}
}
