package workspace

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func migrationRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	git(t, dir, "init", "-b", "main")
	writeFile(t, filepath.Join(dir, "base.txt"), "hello\n", 0o644)
	git(t, dir, "add", "base.txt")
	git(t, dir, "commit", "-m", "initial")
	return dir
}

func TestExportImportGitState(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	origin := filepath.Join(tmp, "origin.git")
	if err := os.MkdirAll(origin, 0o755); err != nil {
		t.Fatal(err)
	}
	git(t, origin, "init", "--bare", "-b", "main")

	srcRepo := migrationRepo(t)
	git(t, srcRepo, "remote", "add", "origin", origin)
	git(t, srcRepo, "push", "-u", "origin", "main")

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
	writeFile(t, filepath.Join(srcWT, "committed.txt"), "local commit\n", 0o644)
	git(t, srcWT, "add", "committed.txt")
	git(t, srcWT, "commit", "-m", "local work")
	// Staged change
	writeFile(t, filepath.Join(srcWT, "base.txt"), "hello staged\n", 0o644)
	git(t, srcWT, "add", "base.txt")
	// Unstaged change
	writeFile(t, filepath.Join(srcWT, "committed.txt"), "local commit\nunstaged edit\n", 0o644)
	// Untracked file
	writeFile(t, filepath.Join(srcWT, "newfile.txt"), "untracked\n", 0o644)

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
	writeFile(t, filepath.Join(dstRepo, "base.txt"), "dirty dst main\n", 0o644)

	dstWT := filepath.Join(tmp, "dst-wt")
	res, err := ImportGitState(ctx, dstRepo, dstWT, tr)
	if err != nil {
		t.Fatalf("ImportGitState: %v", err)
	}
	if res.WorktreePath != dstWT || !res.CreatedWorktree || res.IsolatedDueToDirty {
		t.Fatalf("unexpected result: %+v", res)
	}

	// Matching file contents alone would miss lost commits or a flattened index.
	if got := gitOutput(t, dstWT, "rev-parse", "HEAD"); got != gitOutput(t, srcWT, "rev-parse", "HEAD") {
		t.Fatalf("imported HEAD = %s", got)
	}
	if got := gitOutput(t, dstWT, "status", "--porcelain"); got != "M  base.txt\n M committed.txt\n?? newfile.txt" {
		t.Fatalf("imported status = %q", got)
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
	srcRepo := migrationRepo(t)
	git(t, srcRepo, "checkout", "-b", "feat/direct")
	writeFile(t, filepath.Join(srcRepo, "direct.txt"), "from src\n", 0o644)

	dstRepo := filepath.Join(tmp, "dst")
	if err := Clone(ctx, srcRepo, dstRepo); err != nil {
		t.Fatalf("clone: %v", err)
	}
	git(t, dstRepo, "checkout", "main")
	// Make dstRepo dirty.
	writeFile(t, filepath.Join(dstRepo, "base.txt"), "local edit in dst\n", 0o644)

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
