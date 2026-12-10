package workspace

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func initTestRepo(t *testing.T, dir string) {
	t.Helper()
	ctx := context.Background()
	for _, args := range [][]string{
		{"init", "-b", "main"},
		{"config", "user.email", "test@example.com"},
		{"config", "user.name", "Test"},
	} {
		if out, err := Run(ctx, dir, args...); err != nil {
			t.Fatalf("git %v: %v (%s)", args, err, out)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "base.txt"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := Run(ctx, dir, "add", "base.txt"); err != nil {
		t.Fatalf("git add: %v (%s)", err, out)
	}
	if out, err := Run(ctx, dir, "commit", "-m", "initial"); err != nil {
		t.Fatalf("git commit: %v (%s)", err, out)
	}
}

func TestExportImportGitState(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	origin := filepath.Join(tmp, "origin.git")
	if err := os.MkdirAll(origin, 0o755); err != nil {
		t.Fatal(err)
	}
	if out, err := Run(ctx, origin, "init", "--bare", "-b", "main"); err != nil {
		t.Fatalf("init bare: %v (%s)", err, out)
	}

	srcRepo := filepath.Join(tmp, "src")
	if err := os.MkdirAll(srcRepo, 0o755); err != nil {
		t.Fatal(err)
	}
	initTestRepo(t, srcRepo)
	if out, err := Run(ctx, srcRepo, "remote", "add", "origin", origin); err != nil {
		t.Fatalf("remote add: %v (%s)", err, out)
	}
	if out, err := Run(ctx, srcRepo, "push", "-u", "origin", "main"); err != nil {
		t.Fatalf("push: %v (%s)", err, out)
	}

	// Clone into dstRepo before local commits exist.
	dstRepo := filepath.Join(tmp, "dst")
	if err := Clone(ctx, origin, dstRepo); err != nil {
		t.Fatalf("clone dst: %v", err)
	}

	// Create a worktree in srcRepo with a local branch, unpushed commit, staged, unstaged and untracked files.
	srcWT := filepath.Join(tmp, "src-wt")
	if err := AddWorktree(ctx, srcRepo, srcWT, "feat/migrate-test", "main"); err != nil {
		t.Fatalf("add worktree: %v", err)
	}
	if err := os.WriteFile(filepath.Join(srcWT, "committed.txt"), []byte("local commit\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := Run(ctx, srcWT, "add", "committed.txt"); err != nil {
		t.Fatalf("add: %v (%s)", err, out)
	}
	if out, err := Run(ctx, srcWT, "commit", "-m", "local work"); err != nil {
		t.Fatalf("commit: %v (%s)", err, out)
	}
	// Staged change
	if err := os.WriteFile(filepath.Join(srcWT, "base.txt"), []byte("hello staged\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := Run(ctx, srcWT, "add", "base.txt"); err != nil {
		t.Fatalf("stage: %v (%s)", err, out)
	}
	// Unstaged change
	if err := os.WriteFile(filepath.Join(srcWT, "committed.txt"), []byte("local commit\nunstaged edit\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Untracked file
	if err := os.WriteFile(filepath.Join(srcWT, "newfile.txt"), []byte("untracked\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	tr, err := ExportGitState(ctx, srcWT, "main")
	if err != nil {
		t.Fatalf("ExportGitState: %v", err)
	}
	if !tr.IsWorktree {
		t.Fatalf("expected IsWorktree=true")
	}
	if tr.Branch != "feat/migrate-test" {
		t.Fatalf("expected branch feat/migrate-test, got %q", tr.Branch)
	}

	// Dirty dstRepo main checkout to verify it is untouched.
	if err := os.WriteFile(filepath.Join(dstRepo, "base.txt"), []byte("dirty dst main\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	dstWT := filepath.Join(tmp, "dst-wt")
	res, err := ImportGitState(ctx, dstRepo, dstWT, tr)
	if err != nil {
		t.Fatalf("ImportGitState: %v", err)
	}
	if res.WorktreePath != dstWT || !res.CreatedWorktree || res.IsolatedDueToDirty {
		t.Fatalf("unexpected result: %+v", res)
	}

	// Verify dstWT has exact files.
	gotBase, _ := os.ReadFile(filepath.Join(dstWT, "base.txt"))
	if string(gotBase) != "hello staged\n" {
		t.Fatalf("base.txt mismatch: %q", gotBase)
	}
	gotCommitted, _ := os.ReadFile(filepath.Join(dstWT, "committed.txt"))
	if string(gotCommitted) != "local commit\nunstaged edit\n" {
		t.Fatalf("committed.txt mismatch: %q", gotCommitted)
	}
	gotUntracked, _ := os.ReadFile(filepath.Join(dstWT, "newfile.txt"))
	if string(gotUntracked) != "untracked\n" {
		t.Fatalf("newfile.txt mismatch: %q", gotUntracked)
	}
	// Verify dstRepo main checkout was untouched.
	gotDstMain, _ := os.ReadFile(filepath.Join(dstRepo, "base.txt"))
	if string(gotDstMain) != "dirty dst main\n" {
		t.Fatalf("dst main was modified: %q", gotDstMain)
	}
}

func TestImportGitStateIsolatesWhenTargetMainDirty(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	srcRepo := filepath.Join(tmp, "src")
	if err := os.MkdirAll(srcRepo, 0o755); err != nil {
		t.Fatal(err)
	}
	initTestRepo(t, srcRepo)
	if out, err := Run(ctx, srcRepo, "checkout", "-b", "feat/direct"); err != nil {
		t.Fatalf("checkout: %v (%s)", err, out)
	}
	if err := os.WriteFile(filepath.Join(srcRepo, "direct.txt"), []byte("from src\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	dstRepo := filepath.Join(tmp, "dst")
	if err := Clone(ctx, srcRepo, dstRepo); err != nil {
		t.Fatalf("clone: %v", err)
	}
	if out, err := Run(ctx, dstRepo, "checkout", "main"); err != nil {
		t.Fatalf("checkout main: %v (%s)", err, out)
	}
	// Make dstRepo dirty.
	if err := os.WriteFile(filepath.Join(dstRepo, "base.txt"), []byte("local edit in dst\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	tr, err := ExportGitState(ctx, srcRepo, "main")
	if err != nil {
		t.Fatalf("ExportGitState: %v", err)
	}
	if tr.IsWorktree {
		t.Fatalf("expected IsWorktree=false")
	}

	dstWT := filepath.Join(tmp, "dst-isolated-wt")
	res, err := ImportGitState(ctx, dstRepo, dstWT, tr)
	if err != nil {
		t.Fatalf("ImportGitState: %v", err)
	}
	if !res.IsolatedDueToDirty || !res.CreatedWorktree || res.WorktreePath != dstWT {
		t.Fatalf("expected isolated worktree, got %+v", res)
	}
	gotDirect, _ := os.ReadFile(filepath.Join(dstWT, "direct.txt"))
	if string(gotDirect) != "from src\n" {
		t.Fatalf("direct.txt mismatch: %q", gotDirect)
	}
	gotDstMain, _ := os.ReadFile(filepath.Join(dstRepo, "base.txt"))
	if string(gotDstMain) != "local edit in dst\n" {
		t.Fatalf("dst main was modified: %q", gotDstMain)
	}
}
