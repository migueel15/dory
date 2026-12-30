package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// repo makes a repository with one commit on main.
func repo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	git(t, dir, "init", "-q", "-b", "main")
	git(t, dir, "commit", "-q", "--allow-empty", "-m", "base")
	return dir
}

func git(t *testing.T, dir string, args ...string) {
	t.Helper()
	if len(args) > 0 && args[0] == "init" {
		t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	}
	args = append([]string{"-c", "user.email=a@b.c", "-c", "user.name=t"}, args...)
	if out, err := Run(context.Background(), dir, args...); err != nil {
		t.Fatalf("git %v: %v (%s)", args, err, out)
	}
}

func gitOutput(t *testing.T, dir string, args ...string) string {
	t.Helper()
	// Preserve the index column of git status --porcelain.
	out, err := gitCommand(t.Context(), dir, args...).Output()
	if err != nil {
		t.Fatalf("git %v: %v", args, err)
	}
	return strings.TrimRight(string(out), "\r\n")
}

func TestBranches(t *testing.T) {
	ctx := context.Background()
	dir := repo(t)
	git(t, dir, "branch", "feat/a")
	b := ListBranches(ctx, dir)
	if b.Current != "main" || !slices.Contains(b.Branches, "main") || !slices.Contains(b.Branches, "feat/a") {
		t.Fatalf("branches = %+v", b)
	}
	if err := SwitchBranch(ctx, dir, "feat/a"); err != nil || ListBranches(ctx, dir).Current != "feat/a" {
		t.Fatalf("switch: %v", err)
	}
	if !BranchExists(ctx, dir, "main") || BranchExists(ctx, dir, "nope") {
		t.Fatal("BranchExists")
	}
}

func TestAddWorktree(t *testing.T) {
	ctx := context.Background()
	r := repo(t)
	dir := filepath.Join(t.TempDir(), "deep", "wt1")
	if err := AddWorktree(ctx, r, dir, "feat/new", "main"); err != nil {
		t.Fatal(err)
	}
	if b, _ := CurrentBranch(ctx, dir); b != "feat/new" {
		t.Fatalf("branch %q", b)
	}
	if !IsLinkedWorktree(dir, "wt1") || IsLinkedWorktree(dir, "other") || IsLinkedWorktree(r, filepath.Base(r)) {
		t.Fatal("IsLinkedWorktree")
	}
	if wts := Worktrees(ctx, r); len(wts) != 1 || wts[0].Branch != "feat/new" {
		t.Fatalf("worktrees %+v", wts)
	}
	// An existing branch is reused.
	git(t, r, "branch", "feat/old")
	dir2 := filepath.Join(t.TempDir(), "wt2")
	if err := AddWorktree(ctx, r, dir2, "feat/old", ""); err != nil {
		t.Fatal(err)
	}
	if b, _ := CurrentBranch(ctx, dir2); b != "feat/old" {
		t.Fatalf("branch %q", b)
	}
	// A branch already checked out elsewhere fails with git's message.
	if err := AddWorktree(ctx, r, filepath.Join(t.TempDir(), "wt3"), "feat/old", ""); err == nil || !strings.HasPrefix(err.Error(), "git worktree:") {
		t.Fatalf("err %v", err)
	}
}

func TestRemoveWorktree(t *testing.T) {
	ctx := context.Background()
	r := repo(t)
	dir := filepath.Join(t.TempDir(), "wt")
	if err := AddWorktree(ctx, r, dir, "feat/x", "main"); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(dir, "wip.txt"), "x", 0o644)
	if err := RemoveWorktree(ctx, dir, false); !errors.Is(err, ErrDirtyWorktree) {
		t.Fatalf("dirty: %v", err)
	}
	if _, err := os.Stat(dir); err != nil {
		t.Fatal("dirty worktree removed")
	}
	if err := RemoveWorktree(ctx, dir, true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("forced removal kept it")
	}
	dir2 := filepath.Join(t.TempDir(), "wt2")
	if err := AddWorktree(ctx, r, dir2, "feat/y", "main"); err != nil {
		t.Fatal(err)
	}
	if err := RemoveWorktree(ctx, dir2, false); err != nil {
		t.Fatalf("clean: %v", err)
	}
	if _, err := os.Stat(dir2); !os.IsNotExist(err) {
		t.Fatalf("clean worktree still present: %v", err)
	}
}

func TestDiff(t *testing.T) {
	ctx := context.Background()
	r := repo(t)
	writeFile(t, filepath.Join(r, "a.txt"), "1\n", 0o644)
	git(t, r, "add", ".")
	git(t, r, "commit", "-q", "-m", "a")
	git(t, r, "checkout", "-q", "-b", "feat")
	writeFile(t, filepath.Join(r, "b.txt"), "committed\n", 0o644)
	git(t, r, "add", ".")
	git(t, r, "commit", "-q", "-m", "b")
	writeFile(t, filepath.Join(r, "c.txt"), "untracked\n", 0o644) // never added

	d, err := Diff(ctx, r, "", "main")
	if err != nil || d.Base != "main" || !strings.Contains(d.Diff, "+committed") || !strings.Contains(d.Diff, "+untracked") {
		t.Fatalf("against base: %+v %v", d, err)
	}
	if !slices.Contains(d.Branches, "main") || !slices.Contains(d.Branches, "feat") {
		t.Fatalf("branches %v", d.Branches)
	}
	d, err = Diff(ctx, r, "HEAD", "main")
	if err != nil || d.Base != "HEAD" || strings.Contains(d.Diff, "+committed") || !strings.Contains(d.Diff, "+untracked") {
		t.Fatalf("against HEAD: %+v %v", d, err)
	}
	if d, err = Diff(ctx, r, "no-such-ref", ""); err != nil || d.Base != "HEAD" {
		t.Fatalf("unknown ref: %+v %v", d, err)
	}
	if d, err = Diff(ctx, t.TempDir(), "", ""); err != nil || d.Diff != "" || d.Branches == nil {
		t.Fatalf("not a repository: %+v %v", d, err)
	}
}

func TestDiffUsesClosestBase(t *testing.T) {
	ctx := context.Background()
	commit := func(dir, name string) {
		writeFile(t, filepath.Join(dir, name), name+"\n", 0o644)
		git(t, dir, "add", ".")
		git(t, dir, "commit", "-q", "-m", name)
	}
	// The clone's main stays behind; feat starts from the updated origin/main.
	origin := repo(t)
	clone := filepath.Join(t.TempDir(), "clone")
	git(t, filepath.Dir(clone), "clone", "-q", origin, clone)
	commit(origin, "merged-by-others")
	git(t, clone, "fetch", "-q", "origin")
	git(t, clone, "checkout", "-q", "--no-track", "-b", "feat", "origin/main")
	commit(clone, "own-work")

	check := func(state string) {
		t.Helper()
		d, err := Diff(ctx, clone, "", "main")
		if err != nil || d.Base != "main" || !strings.Contains(d.Diff, "+own-work") || strings.Contains(d.Diff, "merged-by-others") {
			t.Fatalf("%s: %+v %v", state, d, err)
		}
	}
	check("stale main")

	git(t, clone, "checkout", "-q", "main")
	commit(clone, "unpushed")
	git(t, clone, "checkout", "-q", "feat")
	check("diverged main")

	// Work that starts from unpushed local commits keeps the local branch.
	git(t, clone, "checkout", "-q", "-b", "from-local", "main")
	commit(clone, "own-work")
	d, err := Diff(ctx, clone, "", "main")
	if err != nil || !strings.Contains(d.Diff, "+own-work") || strings.Contains(d.Diff, "unpushed") {
		t.Fatalf("unpushed main: %+v %v", d, err)
	}

	git(t, clone, "checkout", "-q", "feat")
	git(t, clone, "branch", "-q", "-D", "main")
	check("no local main")
}

func TestPull(t *testing.T) {
	origin := repo(t)
	clone := filepath.Join(t.TempDir(), "clone")
	git(t, filepath.Dir(clone), "clone", origin, clone)
	git(t, origin, "commit", "--allow-empty", "-m", "two")
	ctx := context.Background()
	count := func() int {
		out := gitOutput(t, clone, "log", "--oneline")
		return len(strings.Split(out, "\n"))
	}
	// Uncommitted changes keep the checkout as it is.
	writeFile(t, filepath.Join(clone, "wip"), "x", 0o644)
	if err := Pull(ctx, clone, "main"); !errors.Is(err, ErrDirtyWorktree) || count() != 1 {
		t.Fatalf("pulled with a dirty tree: %v", err)
	}
	if err := os.Remove(filepath.Join(clone, "wip")); err != nil {
		t.Fatal(err)
	}
	// Another branch is left alone.
	if err := Pull(ctx, clone, "other"); err != nil || count() != 1 {
		t.Fatal(err)
	}
	if err := Pull(ctx, clone, "main"); err != nil || count() != 2 {
		t.Fatalf("not fast-forwarded: %v", err)
	}
}

func TestValidBranchName(t *testing.T) {
	if !ValidBranchName("feat/a") || ValidBranchName("a..b") {
		t.Fatal("ValidBranchName")
	}
}

func TestRemoteBranches(t *testing.T) {
	ctx := context.Background()
	origin := repo(t)
	clone := filepath.Join(t.TempDir(), "clone")
	git(t, origin, "checkout", "-q", "-b", "feat/remote")
	git(t, origin, "commit", "-q", "--allow-empty", "-m", "remote-commit")
	git(t, origin, "checkout", "-q", "main")

	git(t, filepath.Dir(clone), "clone", "-q", origin, clone)

	// Remote branches appear deduplicated alongside local ones, without HEAD.
	b := ListBranches(ctx, clone)
	if b.Current != "main" || !slices.Contains(b.Branches, "main") || !slices.Contains(b.Branches, "feat/remote") || slices.Contains(b.Branches, "HEAD") {
		t.Fatalf("branches = %+v", b)
	}
	if len(b.Branches) != 2 {
		t.Fatalf("expected 2 deduplicated branches, got %+v", b.Branches)
	}

	// New branch created on origin after clone appears after FetchOrigin.
	git(t, origin, "checkout", "-q", "-b", "feat/later")
	git(t, origin, "commit", "-q", "--allow-empty", "-m", "later-commit")
	git(t, origin, "checkout", "-q", "main")
	if err := FetchOrigin(ctx, clone); err != nil {
		t.Fatalf("FetchOrigin: %v", err)
	}
	b = ListBranches(ctx, clone)
	if !slices.Contains(b.Branches, "feat/later") {
		t.Fatalf("missing feat/later after fetch: %+v", b.Branches)
	}

	// Switching to a remote-only branch creates a local tracking branch.
	if err := SwitchBranch(ctx, clone, "feat/remote"); err != nil {
		t.Fatalf("SwitchBranch remote: %v", err)
	}
	if cur, _ := CurrentBranch(ctx, clone); cur != "feat/remote" {
		t.Fatalf("current = %q", cur)
	}
	if up, err := Output(ctx, clone, "rev-parse", "--abbrev-ref", "@{u}"); err != nil || up != "origin/feat/remote" {
		t.Fatalf("upstream = %q (%v)", up, err)
	}

	// AddWorktree on a remote-only branch tracks origin/<branch> instead of branching from HEAD.
	wt := filepath.Join(t.TempDir(), "wt-later")
	if err := AddWorktree(ctx, clone, wt, "feat/later", ""); err != nil {
		t.Fatalf("AddWorktree remote: %v", err)
	}
	if cur, _ := CurrentBranch(ctx, wt); cur != "feat/later" {
		t.Fatalf("wt branch = %q", cur)
	}
	if up, err := Output(ctx, wt, "rev-parse", "--abbrev-ref", "@{u}"); err != nil || up != "origin/feat/later" {
		t.Fatalf("wt upstream = %q (%v)", up, err)
	}
	if msg := gitOutput(t, wt, "log", "-1", "--format=%s"); msg != "later-commit" {
		t.Fatalf("wt tip = %q, want later-commit", msg)
	}

	// AddWorktree with a remote-only base branch resolves origin/<base>.
	git(t, origin, "checkout", "-q", "-b", "feat/remote-base")
	git(t, origin, "commit", "-q", "--allow-empty", "-m", "remote-base-commit")
	git(t, origin, "checkout", "-q", "main")
	if err := FetchOrigin(ctx, clone); err != nil {
		t.Fatalf("FetchOrigin 2: %v", err)
	}
	wtBase := filepath.Join(t.TempDir(), "wt-base")
	if err := AddWorktree(ctx, clone, wtBase, "feat/derived", "feat/remote-base"); err != nil {
		t.Fatalf("AddWorktree remote base: %v", err)
	}
	if msg := gitOutput(t, wtBase, "log", "-1", "--format=%s"); msg != "remote-base-commit" {
		t.Fatalf("wtBase tip = %q, want remote-base-commit", msg)
	}
}

func staleClone(t *testing.T) string {
	t.Helper()
	origin := repo(t)
	clone := filepath.Join(t.TempDir(), "clone")
	git(t, filepath.Dir(clone), "clone", "-q", origin, clone)
	git(t, origin, "commit", "-q", "--allow-empty", "-m", "merged-later")
	return clone
}

func TestAddWorktreeStartsFromFreshBase(t *testing.T) {
	ctx := context.Background()
	clone := staleClone(t)

	// Without and with an explicit base, a stale local main starts from origin.
	for i, base := range []string{"", "main"} {
		wt := filepath.Join(t.TempDir(), "wt")
		if err := AddWorktree(ctx, clone, wt, "feat/new"+string(rune('a'+i)), base); err != nil {
			t.Fatalf("AddWorktree(%q): %v", base, err)
		}
		if msg := gitOutput(t, wt, "log", "-1", "--format=%s"); msg != "merged-later" {
			t.Fatalf("base %q: tip = %q, want merged-later", base, msg)
		}
	}
}

func TestAddWorktreeNoSyncBase(t *testing.T) {
	ctx := context.Background()
	clone := staleClone(t)

	wt := filepath.Join(t.TempDir(), "wt")
	if err := AddWorktree(ctx, clone, wt, "feat/local-only", "main", WorktreeOptions{SyncBase: false}); err != nil {
		t.Fatalf("AddWorktree(SyncBase=false): %v", err)
	}
	if msg := gitOutput(t, wt, "log", "-1", "--format=%s"); msg != "base" {
		t.Fatalf("SyncBase=false tip = %q, want base", msg)
	}
}

func TestListBranchesDefaultNonMain(t *testing.T) {
	ctx := context.Background()
	origin := t.TempDir()
	git(t, origin, "init", "-q", "-b", "dev")
	git(t, origin, "config", "user.email", "t@t")
	git(t, origin, "config", "user.name", "t")
	git(t, origin, "commit", "-q", "--allow-empty", "-m", "init-dev")
	git(t, origin, "checkout", "-q", "-b", "feat/other")
	git(t, origin, "commit", "-q", "--allow-empty", "-m", "other")
	git(t, origin, "checkout", "-q", "dev")

	clone := filepath.Join(t.TempDir(), "clone")
	git(t, filepath.Dir(clone), "clone", "-q", origin, clone)
	git(t, clone, "checkout", "-q", "feat/other")

	b := ListBranches(ctx, clone)
	if b.Current != "feat/other" {
		t.Fatalf("Current = %q, want feat/other", b.Current)
	}
	if b.Default != "dev" {
		t.Fatalf("Default = %q, want dev", b.Default)
	}
}

func TestAddWorktreeCleanupOnCancelAndRetry(t *testing.T) {
	defer func(old time.Duration) { gitWaitDelay = old }(gitWaitDelay)
	gitWaitDelay = 200 * time.Millisecond
	ctx := context.Background()
	r := repo(t)

	// Commit a file with a slow smudge filter so git is cancelled mid-checkout
	// while the worktree is still marked "locked initializing".
	writeFile(t, filepath.Join(r, ".gitattributes"), "*.slow filter=slow\n", 0o644)
	writeFile(t, filepath.Join(r, "data.slow"), "payload\n", 0o644)
	git(t, r, "add", ".gitattributes", "data.slow")
	git(t, r, "commit", "-q", "-m", "add slow file")
	git(t, r, "config", "filter.slow.smudge", "sleep 30")

	// 1. New branch: cancelled mid-checkout cleans up locked worktree, dir, and new branch.
	dirNew := filepath.Join(t.TempDir(), "wt-new")
	cancelCtx, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
	defer cancel()
	if err := AddWorktree(cancelCtx, r, dirNew, "feat/cancelled", "main", WorktreeOptions{SyncBase: false}); err == nil {
		t.Fatal("expected error from cancelled AddWorktree")
	}
	if _, err := os.Stat(dirNew); !os.IsNotExist(err) {
		t.Fatalf("partial worktree dir still exists: %v", err)
	}
	if wts := Worktrees(ctx, r); len(wts) != 0 {
		t.Fatalf("expected no worktrees after cleanup, got %+v", wts)
	}
	if BranchExists(ctx, r, "feat/cancelled") {
		t.Fatal("newly created branch should have been deleted on cancel")
	}

	// 2. Existing branch: cancelled mid-checkout cleans up locked worktree and dir,
	// but preserves the pre-existing branch.
	git(t, r, "branch", "feat/existing")
	dirExisting := filepath.Join(t.TempDir(), "wt-existing")
	cancelCtx2, cancel2 := context.WithTimeout(ctx, 250*time.Millisecond)
	defer cancel2()
	if err := AddWorktree(cancelCtx2, r, dirExisting, "feat/existing", "", WorktreeOptions{SyncBase: false}); err == nil {
		t.Fatal("expected error from cancelled AddWorktree on existing branch")
	}
	if _, err := os.Stat(dirExisting); !os.IsNotExist(err) {
		t.Fatalf("partial worktree dir still exists: %v", err)
	}
	if wts := Worktrees(ctx, r); len(wts) != 0 {
		t.Fatalf("expected no worktrees after cleanup, got %+v", wts)
	}
	if !BranchExists(ctx, r, "feat/existing") {
		t.Fatal("pre-existing branch must not be deleted on cancel")
	}

	// 3. Pre-existing directory must not be deleted when AddWorktree fails.
	existingDir := filepath.Join(t.TempDir(), "keep-me")
	keepFile := filepath.Join(existingDir, "important.txt")
	writeFile(t, keepFile, "do not delete", 0o644)
	if err := AddWorktree(ctx, r, existingDir, "feat/collision", "main", WorktreeOptions{SyncBase: false}); err == nil {
		t.Fatal("expected error when target directory already exists")
	}
	if _, err := os.Stat(keepFile); err != nil {
		t.Fatalf("pre-existing directory was deleted: %v", err)
	}

	// 4. Remove the slow smudge filter and verify both branches can be retried cleanly.
	git(t, r, "config", "--unset", "filter.slow.smudge")
	if err := AddWorktree(ctx, r, dirNew, "feat/cancelled", "main", WorktreeOptions{SyncBase: false}); err != nil {
		t.Fatalf("retry new branch: %v", err)
	}
	if err := AddWorktree(ctx, r, dirExisting, "feat/existing", "", WorktreeOptions{SyncBase: false}); err != nil {
		t.Fatalf("retry existing branch: %v", err)
	}
}
