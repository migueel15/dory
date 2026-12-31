package workspace

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// RenameBranch renames oldBranch to newBranch in dir without forcing or
// deleting any existing branch.
func RenameBranch(ctx context.Context, dir, oldBranch, newBranch string) error {
	if dir == "" || oldBranch == "" || newBranch == "" || oldBranch == newBranch {
		return nil
	}
	if !ValidBranchName(newBranch) {
		return fmt.Errorf("invalid branch name: %s", newBranch)
	}
	out, err := Run(ctx, dir, "branch", "-m", oldBranch, newBranch)
	if err != nil {
		return fmt.Errorf("git branch -m: %s", strings.TrimSpace(string(out)))
	}
	return nil
}

// GitOpInProgress reports whether dir has an active rebase, merge, cherry-pick
// or bisect operation that makes renaming the branch unsafe.
func GitOpInProgress(ctx context.Context, dir string) bool {
	gitDir, err := Output(ctx, dir, "rev-parse", "--path-format=absolute", "--git-dir")
	if err != nil || strings.TrimSpace(gitDir) == "" {
		return true
	}
	for _, marker := range []string{
		"rebase-merge",
		"rebase-apply",
		"MERGE_HEAD",
		"CHERRY_PICK_HEAD",
		"REVERT_HEAD",
		"BISECT_LOG",
	} {
		if _, err := os.Stat(filepath.Join(gitDir, marker)); err == nil {
			return true
		}
	}
	return false
}

// HasUpstream reports whether branch (or HEAD when branch is empty) has an
// upstream tracking branch configured.
func HasUpstream(ctx context.Context, dir, branch string) bool {
	ref := "@{u}"
	if branch != "" {
		ref = branch + "@{u}"
	}
	_, err := Run(ctx, dir, "rev-parse", "--abbrev-ref", "--symbolic-full-name", ref)
	return err == nil
}

// RemoteHeadExists checks with a bounded ls-remote call whether origin already
// has a head ref for branch. It returns (exists, checked): when checked is
// false (e.g. network error or timeout), callers must treat the remote state as
// uncertain and avoid unsafe renames.
func RemoteHeadExists(ctx context.Context, dir, branch string) (exists bool, checked bool) {
	if dir == "" || branch == "" {
		return false, true
	}
	if !HasOrigin(ctx, dir) {
		return false, true
	}
	if RemoteBranchExists(ctx, dir, branch) {
		return true, true
	}
	checkCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	out, err := Output(checkCtx, dir, "ls-remote", "--heads", "origin", "refs/heads/"+branch)
	if err != nil {
		return false, false
	}
	return strings.TrimSpace(out) != "", true
}
