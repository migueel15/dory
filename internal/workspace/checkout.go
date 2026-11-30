package workspace

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/cmdexec"
)

// CloneTimeout is how long a git clone (and the peer call wrapping it) may run.
const CloneTimeout = 10 * time.Minute

// Checkout is what Dory detects in a folder to create a project from it.
type Checkout struct {
	Path          string `json:"path"`
	Name          string `json:"name"`
	Git           bool   `json:"git"`
	Remote        string `json:"remote"`
	DefaultBranch string `json:"default_branch"`
}

// Inspect reads the name, remote and default branch of a checkout.
func Inspect(ctx context.Context, dir string) Checkout {
	c := Checkout{Path: dir, Name: filepath.Base(dir)}
	git := func(args ...string) string {
		out, err := Output(ctx, dir, args...)
		if err != nil {
			return ""
		}
		return out
	}
	if git("rev-parse", "--is-inside-work-tree") != "true" {
		return c
	}
	c.Git = true
	if top := git("rev-parse", "--show-toplevel"); top != "" {
		c.Path, c.Name = top, filepath.Base(top)
	}
	c.Remote = git("remote", "get-url", "origin")
	if ref := git("symbolic-ref", "--short", "refs/remotes/origin/HEAD"); ref != "" {
		c.DefaultBranch = strings.TrimPrefix(ref, "origin/")
	} else {
		c.DefaultBranch = git("branch", "--show-current")
	}
	if name := RepoName(c.Remote); name != "" {
		c.Name = name
	}
	return c
}

// RepoName extracts the repository name from a git remote URL or path.
func RepoName(remote string) string {
	u := strings.TrimSpace(remote)
	u = strings.TrimRight(u, `/\`)
	if i := strings.LastIndexAny(u, `/\:`); i >= 0 {
		u = u[i+1:]
	}
	u = strings.TrimSuffix(u, ".git")
	u = strings.TrimSpace(u)
	if u == "" || u == "." || u == ".." {
		return ""
	}
	return u
}

// Clone clones remote into dir using this node's git configuration and
// credentials. Parent directories are created first. If dir did not exist
// before the call and git clone fails, dir is removed.
func Clone(ctx context.Context, remote, dir string) error {
	ctx, cancel := context.WithTimeout(ctx, CloneTimeout)
	defer cancel()
	_, statErr := os.Stat(dir)
	existed := statErr == nil
	if err := os.MkdirAll(filepath.Dir(dir), 0o755); err != nil {
		return apperr.Wrap(apperr.Invalid, err, "cannot create parent directories")
	}
	cmd := cmdexec.CommandContext(ctx, "git", "clone", "--", remote, dir)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	out, err := cmd.CombinedOutput()
	if err != nil {
		if !existed {
			_ = os.RemoveAll(dir)
		}
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return apperr.Wrap(apperr.Upstream, err, "git clone failed").With("detail", msg)
	}
	return nil
}
