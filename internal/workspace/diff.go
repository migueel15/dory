package workspace

import (
	"context"
	"strings"

	"github.com/migueel15/dory/internal/cmdexec"
)

// WorkDiff is the diff of a folder and what it was compared with: Base is the
// reference chosen ("" for the uncommitted changes, HEAD), and Branches are
// the local branches it can be compared with instead.
type WorkDiff struct {
	Diff     string   `json:"diff"`
	Base     string   `json:"base"`
	Branches []string `json:"branches"`
}

// Diff compares the folder dir with against: a branch, from the point the work
// left it (merge-base), or "HEAD" for only what is not committed. Empty
// against uses base, the branch the thread started from.
func Diff(ctx context.Context, dir, against, base string) (WorkDiff, error) {
	out := WorkDiff{Branches: []string{}}
	if _, err := Output(ctx, dir, "rev-parse", "--git-dir"); err != nil {
		return out, nil
	}
	if refs, err := Output(ctx, dir, "for-each-ref", "--format=%(refname:short)", "refs/heads"); err == nil {
		out.Branches = append(out.Branches, strings.Fields(refs)...)
	}
	if against == "" {
		against = base
	}
	if against == "" || strings.HasPrefix(against, "-") {
		against = "HEAD"
	}
	out.Base = against
	ref := "HEAD"
	if against != "HEAD" {
		mb, err := MergeBase(ctx, dir, against)
		if err != nil {
			// An unknown reference falls back to the uncommitted changes.
			out.Base = "HEAD"
		} else {
			ref = mb
		}
	}
	// Against a snapshot of the folder, so new files not yet added count too.
	args := []string{"diff", ref}
	if tree := Snapshot(ctx, RepoRoot(ctx, dir)); tree != "" {
		args = append(args, tree)
	}
	diff, err := cmdexec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...).Output()
	out.Diff = string(diff)
	return out, err
}

// MergeBase is the commit where the work in dir left the branch against. The
// local branch is often behind origin, and worktrees start from origin then,
// so the closer of both starting points is used: the stale one would count
// what others merged since as changes of this work.
func MergeBase(ctx context.Context, dir, against string) (string, error) {
	local, err := Output(ctx, dir, "merge-base", against, "HEAD")
	if !RemoteBranchExists(ctx, dir, against) {
		return local, err
	}
	remote, remoteErr := Output(ctx, dir, "merge-base", "refs/remotes/origin/"+against, "HEAD")
	if remoteErr != nil {
		return local, err
	}
	if err != nil {
		return remote, nil
	}
	if _, err := Run(ctx, dir, "merge-base", "--is-ancestor", local, remote); err == nil {
		return remote, nil
	}
	return local, nil
}
