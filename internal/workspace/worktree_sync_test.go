package workspace

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/apperr"
)

func setupRemoteAndClone(t *testing.T) (remote, clone string) {
	t.Helper()
	ctx := context.Background()
	tmp := t.TempDir()
	remote = filepath.Join(tmp, "remote.git")
	if out, err := Run(ctx, tmp, "init", "--bare", "-b", "main", remote); err != nil {
		t.Fatalf("git init --bare: %v (%s)", err, out)
	}
	seed := filepath.Join(tmp, "seed")
	if err := os.MkdirAll(seed, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"init", "-b", "main"},
		{"config", "user.email", "test@example.com"},
		{"config", "user.name", "Test"},
	} {
		if out, err := Run(ctx, seed, args...); err != nil {
			t.Fatalf("git %v: %v (%s)", args, err, out)
		}
	}
	if err := os.WriteFile(filepath.Join(seed, "a.txt"), []byte("base\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"add", "."},
		{"commit", "-m", "base"},
		{"remote", "add", "origin", remote},
		{"push", "-u", "origin", "main"},
	} {
		if out, err := Run(ctx, seed, args...); err != nil {
			t.Fatalf("git %v: %v (%s)", args, err, out)
		}
	}
	clone = filepath.Join(tmp, "clone")
	if out, err := Run(ctx, tmp, "clone", remote, clone); err != nil {
		t.Fatalf("git clone: %v (%s)", err, out)
	}
	for _, args := range [][]string{
		{"config", "user.email", "test@example.com"},
		{"config", "user.name", "Test"},
	} {
		if out, err := Run(ctx, clone, args...); err != nil {
			t.Fatalf("git %v: %v (%s)", args, err, out)
		}
	}
	return remote, clone
}

func commitAndPushFromOther(t *testing.T, remote, branch, file, content, msg string) {
	t.Helper()
	ctx := context.Background()
	other := filepath.Join(t.TempDir(), "other")
	if out, err := Run(ctx, filepath.Dir(other), "clone", remote, other); err != nil {
		t.Fatalf("clone other: %v (%s)", err, out)
	}
	for _, args := range [][]string{
		{"config", "user.email", "test@example.com"},
		{"config", "user.name", "Test"},
		{"checkout", branch},
	} {
		if out, err := Run(ctx, other, args...); err != nil {
			t.Fatalf("git %v: %v (%s)", args, err, out)
		}
	}
	if err := os.WriteFile(filepath.Join(other, file), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"add", "."},
		{"commit", "-m", msg},
		{"push", "origin", branch},
	} {
		if out, err := Run(ctx, other, args...); err != nil {
			t.Fatalf("git %v: %v (%s)", args, err, out)
		}
	}
}

func commitLocal(t *testing.T, dir, file, content, msg string) {
	t.Helper()
	ctx := context.Background()
	if err := os.WriteFile(filepath.Join(dir, file), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"add", "."},
		{"commit", "-m", msg},
	} {
		if out, err := Run(ctx, dir, args...); err != nil {
			t.Fatalf("git %v: %v (%s)", args, err, out)
		}
	}
}

func TestAddWorktreeSyncTable(t *testing.T) {
	ctx := context.Background()

	t.Run("base behind origin starts from origin", func(t *testing.T) {
		remote, clone := setupRemoteAndClone(t)
		commitAndPushFromOther(t, remote, "main", "r.txt", "remote\n", "remote-tip")
		wt := filepath.Join(t.TempDir(), "wt")
		res, err := addWorktree(ctx, clone, wt, "feat/behind", "main", true)
		if err != nil {
			t.Fatalf("addWorktree: %v", err)
		}
		if !res.CreatedBranch || res.DivergedBase != "" || res.DivergedBranch != "" {
			t.Fatalf("unexpected res: %+v", res)
		}
		msg, _ := Output(ctx, wt, "log", "-1", "--format=%s")
		if msg != "remote-tip" {
			t.Fatalf("tip = %q, want remote-tip", msg)
		}
	})

	t.Run("base ahead of origin starts from local", func(t *testing.T) {
		_, clone := setupRemoteAndClone(t)
		commitLocal(t, clone, "l.txt", "local\n", "local-ahead")
		wt := filepath.Join(t.TempDir(), "wt")
		res, err := addWorktree(ctx, clone, wt, "feat/ahead", "main", true)
		if err != nil {
			t.Fatalf("addWorktree: %v", err)
		}
		if res.DivergedBase != "" {
			t.Fatalf("unexpected divergence: %+v", res)
		}
		msg, _ := Output(ctx, wt, "log", "-1", "--format=%s")
		if msg != "local-ahead" {
			t.Fatalf("tip = %q, want local-ahead", msg)
		}
	})

	t.Run("base diverged starts from origin and reports divergence without touching local", func(t *testing.T) {
		remote, clone := setupRemoteAndClone(t)
		commitLocal(t, clone, "l.txt", "local\n", "local-only")
		commitAndPushFromOther(t, remote, "main", "r.txt", "remote\n", "remote-div")
		localBefore, _ := Output(ctx, clone, "rev-parse", "refs/heads/main")

		wt := filepath.Join(t.TempDir(), "wt")
		res, err := addWorktree(ctx, clone, wt, "feat/div-base", "main", true)
		if err != nil {
			t.Fatalf("addWorktree: %v", err)
		}
		if res.DivergedBase != "main" {
			t.Fatalf("DivergedBase = %q, want main", res.DivergedBase)
		}
		msg, _ := Output(ctx, wt, "log", "-1", "--format=%s")
		if msg != "remote-div" {
			t.Fatalf("tip = %q, want remote-div", msg)
		}
		localAfter, _ := Output(ctx, clone, "rev-parse", "refs/heads/main")
		if localBefore != localAfter {
			t.Fatalf("local main changed from %s to %s", localBefore, localAfter)
		}
	})

	t.Run("local-only base starts from local without error", func(t *testing.T) {
		_, clone := setupRemoteAndClone(t)
		if out, err := Run(ctx, clone, "checkout", "-b", "local-base"); err != nil {
			t.Fatalf("checkout -b: %v (%s)", err, out)
		}
		commitLocal(t, clone, "lb.txt", "lb\n", "local-base-tip")
		wt := filepath.Join(t.TempDir(), "wt")
		res, err := addWorktree(ctx, clone, wt, "feat/from-local-base", "local-base", true)
		if err != nil {
			t.Fatalf("addWorktree: %v", err)
		}
		if res.DivergedBase != "" {
			t.Fatalf("unexpected divergence: %+v", res)
		}
		msg, _ := Output(ctx, wt, "log", "-1", "--format=%s")
		if msg != "local-base-tip" {
			t.Fatalf("tip = %q, want local-base-tip", msg)
		}
	})

	t.Run("existing working branch behind origin is fast-forwarded", func(t *testing.T) {
		remote, clone := setupRemoteAndClone(t)
		if out, err := Run(ctx, clone, "checkout", "-b", "feat/work"); err != nil {
			t.Fatalf("checkout -b: %v (%s)", err, out)
		}
		if out, err := Run(ctx, clone, "push", "-u", "origin", "feat/work"); err != nil {
			t.Fatalf("push: %v (%s)", err, out)
		}
		if out, err := Run(ctx, clone, "checkout", "main"); err != nil {
			t.Fatalf("checkout main: %v (%s)", err, out)
		}
		commitAndPushFromOther(t, remote, "feat/work", "w.txt", "work\n", "work-remote")

		wt := filepath.Join(t.TempDir(), "wt")
		res, err := addWorktree(ctx, clone, wt, "feat/work", "", true)
		if err != nil {
			t.Fatalf("addWorktree: %v", err)
		}
		if res.CreatedBranch || res.DivergedBranch != "" {
			t.Fatalf("unexpected res: %+v", res)
		}
		msg, _ := Output(ctx, wt, "log", "-1", "--format=%s")
		if msg != "work-remote" {
			t.Fatalf("tip = %q, want work-remote", msg)
		}
	})

	t.Run("existing working branch diverged is kept as-is and reports divergence", func(t *testing.T) {
		remote, clone := setupRemoteAndClone(t)
		if out, err := Run(ctx, clone, "checkout", "-b", "feat/div-work"); err != nil {
			t.Fatalf("checkout -b: %v (%s)", err, out)
		}
		if out, err := Run(ctx, clone, "push", "-u", "origin", "feat/div-work"); err != nil {
			t.Fatalf("push: %v (%s)", err, out)
		}
		commitLocal(t, clone, "lw.txt", "lw\n", "work-local")
		if out, err := Run(ctx, clone, "checkout", "main"); err != nil {
			t.Fatalf("checkout main: %v (%s)", err, out)
		}
		commitAndPushFromOther(t, remote, "feat/div-work", "rw.txt", "rw\n", "work-remote")

		wt := filepath.Join(t.TempDir(), "wt")
		res, err := addWorktree(ctx, clone, wt, "feat/div-work", "", true)
		if err != nil {
			t.Fatalf("addWorktree: %v", err)
		}
		if res.DivergedBranch != "feat/div-work" {
			t.Fatalf("DivergedBranch = %q, want feat/div-work", res.DivergedBranch)
		}
		msg, _ := Output(ctx, wt, "log", "-1", "--format=%s")
		if msg != "work-local" {
			t.Fatalf("tip = %q, want work-local", msg)
		}
	})

	t.Run("repo without origin works without error", func(t *testing.T) {
		_, clone := setupRemoteAndClone(t)
		if out, err := Run(ctx, clone, "remote", "remove", "origin"); err != nil {
			t.Fatalf("remote remove: %v (%s)", err, out)
		}
		wt := filepath.Join(t.TempDir(), "wt")
		if _, err := addWorktree(ctx, clone, wt, "feat/no-origin", "main", true); err != nil {
			t.Fatalf("addWorktree without origin: %v", err)
		}
	})

	t.Run("failed fetch returns sync_failed with sanitized detail and no leftovers", func(t *testing.T) {
		_, clone := setupRemoteAndClone(t)
		if out, err := Run(ctx, clone, "remote", "set-url", "origin", "https://alice:secret123@127.0.0.1:1/nonexistent.git"); err != nil {
			t.Fatalf("set-url: %v (%s)", err, out)
		}
		wt := filepath.Join(t.TempDir(), "wt")
		_, err := addWorktree(ctx, clone, wt, "feat/fail", "main", true)
		if apperr.CodeOf(err) != apperr.SyncFailed {
			t.Fatalf("code = %q (err=%v), want %q", apperr.CodeOf(err), err, apperr.SyncFailed)
		}
		ae := apperr.As(err)
		if detail, _ := ae.Params["detail"].(string); strings.Contains(detail, "secret123") {
			t.Fatalf("detail leaked credentials: %q", detail)
		}
		if _, statErr := os.Stat(wt); !os.IsNotExist(statErr) {
			t.Fatalf("worktree dir should not exist after failed fetch")
		}
		if BranchExists(ctx, clone, "feat/fail") {
			t.Fatalf("branch feat/fail should not exist after failed fetch")
		}
	})
}

func TestSyncOriginIdleTimeout(t *testing.T) {
	defer func(old time.Duration) { gitWaitDelay = old }(gitWaitDelay)
	gitWaitDelay = 200 * time.Millisecond
	ctx := context.Background()
	_, clone := setupRemoteAndClone(t)

	// Fake upload-pack script that sleeps without output.
	scriptDir := t.TempDir()
	silentPack := filepath.Join(scriptDir, "silent-upload-pack.sh")
	if err := os.WriteFile(silentPack, []byte("#!/bin/sh\nsleep 5\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if out, err := Run(ctx, clone, "config", "remote.origin.uploadpack", silentPack); err != nil {
		t.Fatalf("config uploadpack: %v (%s)", err, out)
	}

	err := syncOriginWithIdle(ctx, clone, 150*time.Millisecond)
	if apperr.CodeOf(err) != apperr.SyncFailed {
		t.Fatalf("silent process: code = %q (err=%v), want sync_failed", apperr.CodeOf(err), err)
	}

	// Fake upload-pack that emits progress to stderr periodically, then runs real git-upload-pack.
	slowPack := filepath.Join(scriptDir, "slow-upload-pack.sh")
	slowBody := "#!/bin/sh\nfor i in 1 2 3 4; do echo \"progress $i\" >&2; sleep 0.08; done\nexec git-upload-pack \"$@\"\n"
	if err := os.WriteFile(slowPack, []byte(slowBody), 0o755); err != nil {
		t.Fatal(err)
	}
	if out, err := Run(ctx, clone, "config", "remote.origin.uploadpack", slowPack); err != nil {
		t.Fatalf("config slow uploadpack: %v (%s)", err, out)
	}

	if err := syncOriginWithIdle(ctx, clone, 250*time.Millisecond); err != nil {
		t.Fatalf("slow process with output should not be cancelled: %v", err)
	}
}
