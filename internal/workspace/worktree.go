package workspace

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/migueel15/dory/internal/apperr"
)

// PrepareTimeout is the maximum time allowed to prepare a thread workspace
// (creating the git worktree and copying included files).
const PrepareTimeout = 30 * time.Minute

// ErrDirtyWorktree says a worktree holds changes that are not committed.
var ErrDirtyWorktree = apperr.New(apperr.DirtyWorktree, "the worktree has uncommitted changes")

// RepoRoot returns the top folder of the repository dir is in, or "".
func RepoRoot(ctx context.Context, dir string) string {
	if dir == "" {
		return ""
	}
	out, err := Output(ctx, dir, "rev-parse", "--show-toplevel")
	if err != nil {
		return ""
	}
	return out
}

// BranchExists says whether repo already has a local branch called name.
func BranchExists(ctx context.Context, repo, name string) bool {
	if repo == "" {
		return false
	}
	_, err := Run(ctx, repo, "rev-parse", "--verify", "--quiet", "refs/heads/"+name)
	return err == nil
}

// RemoteBranchExists says whether repo has a remote-tracking branch origin/name.
func RemoteBranchExists(ctx context.Context, repo, name string) bool {
	if repo == "" || name == "" {
		return false
	}
	_, err := Run(ctx, repo, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/"+name)
	return err == nil
}

// WorktreeOptions controls how AddWorktree prepares the base branch.
type WorktreeOptions struct {
	SyncBase bool
}

// WorktreeResult reports what AddWorktree did, including whether local and
// remote branches diverged so callers can notify the user.
type WorktreeResult struct {
	CreatedBranch  bool
	DivergedBase   string
	DivergedBranch string
}

type syncHookKey struct{}

// WithSyncHook attaches a callback invoked when addWorktree starts syncing
// origin for branch.
func WithSyncHook(ctx context.Context, fn func(branch string)) context.Context {
	return context.WithValue(ctx, syncHookKey{}, fn)
}

func notifySyncHook(ctx context.Context, branch string) {
	if fn, ok := ctx.Value(syncHookKey{}).(func(string)); ok && fn != nil {
		fn(branch)
	}
}

// AddWorktree creates a worktree of repo at dir on branch. A branch that does
// not exist is created, from base when it is given.
func AddWorktree(ctx context.Context, repo, dir, branch, base string, opts ...WorktreeOptions) error {
	syncBase := true
	if len(opts) > 0 {
		syncBase = opts[0].SyncBase
	}
	_, err := addWorktree(ctx, repo, dir, branch, base, syncBase)
	return err
}

// addWorktree reports whether git created the branch and any divergence with
// origin, so callers can undo it or emit a notice.
func addWorktree(ctx context.Context, repo, dir, branch, base string, syncBase bool) (WorktreeResult, error) {
	if err := os.MkdirAll(filepath.Dir(dir), 0o755); err != nil {
		return WorktreeResult{}, err
	}
	created := !BranchExists(ctx, repo, branch)
	syncBranch := branch
	if created {
		if base != "" {
			syncBranch = base
		} else if cur, err := CurrentBranch(ctx, repo); err == nil && cur != "" {
			syncBranch = cur
		}
	}
	if syncBase && HasOrigin(ctx, repo) {
		notifySyncHook(ctx, syncBranch)
		if err := SyncOrigin(ctx, repo); err != nil {
			if ctx.Err() != nil {
				return WorktreeResult{}, ctx.Err()
			}
			if e := apperr.As(err); e != nil && e.Code == apperr.SyncFailed {
				return WorktreeResult{}, e.With("branch", syncBranch)
			}
			return WorktreeResult{}, apperr.New(apperr.SyncFailed, "git fetch origin failed").
				With("branch", syncBranch).
				With("detail", sanitizeGitDetail(err.Error()))
		}
	}
	res := WorktreeResult{CreatedBranch: created}
	args := []string{"worktree", "add"}
	if !created {
		args = append(args, dir, branch)
	} else if base == "" && syncBase && RemoteBranchExists(ctx, repo, branch) {
		args = append(args, "--track", "-b", branch, dir, "origin/"+branch)
	} else {
		args = append(args, "-b", branch, dir)
		if base == "" {
			base, _ = CurrentBranch(ctx, repo)
		}
		if base != "" {
			startPoint := base
			if syncBase && RemoteBranchExists(ctx, repo, base) {
				if !BranchExists(ctx, repo, base) {
					startPoint = "origin/" + base
				} else {
					switch originRelation(ctx, repo, base) {
					case branchBehind:
						startPoint = "origin/" + base
					case branchDiverged:
						startPoint = "origin/" + base
						res.DivergedBase = base
					}
				}
			}
			args = append(args, startPoint)
		}
	}
	_, statErr := os.Stat(dir)
	existedBefore := statErr == nil
	// ErrWaitDelay means git succeeded but a hook kept the pipe open.
	if out, err := Run(ctx, repo, args...); err != nil && !errors.Is(err, exec.ErrWaitDelay) {
		if !existedBefore {
			cleanupWorktree(ctx, repo, dir, branch, created)
		}
		return WorktreeResult{}, fmt.Errorf("git worktree: %s", strings.TrimSpace(string(out)))
	}
	if !created && syncBase && RemoteBranchExists(ctx, repo, branch) {
		switch originRelation(ctx, repo, branch) {
		case branchBehind:
			if out, err := Run(ctx, dir, "merge", "--ff-only", "--quiet", "refs/remotes/origin/"+branch); err != nil {
				log.Printf("workspace: fast-forward %s: %v (%s)", branch, err, strings.TrimSpace(string(out)))
			}
		case branchDiverged:
			res.DivergedBranch = branch
		}
	}
	return res, nil
}

// cleanupWorktree performs best-effort cleanup of a partial worktree and any
// newly created branch after git worktree add fails or is cancelled.
func cleanupWorktree(ctx context.Context, repo, dir, branch string, deleteBranch bool) {
	baseCtx := context.WithoutCancel(ctx)
	runStep := func(args ...string) ([]byte, error) {
		stepCtx, cancel := context.WithTimeout(baseCtx, 30*time.Second)
		defer cancel()
		return Run(stepCtx, repo, args...)
	}
	// Git marks a worktree "locked initializing" while checking out; unlock and
	// double-force remove so interrupted checkouts do not leave locked entries.
	_, _ = runStep("worktree", "unlock", dir)
	if out, err := runStep("worktree", "remove", "--force", "--force", dir); err != nil {
		if _, statErr := os.Stat(dir); statErr == nil {
			if rmErr := os.RemoveAll(dir); rmErr != nil {
				log.Printf("workspace: cleanup remove %s: %v (git: %s)", dir, rmErr, strings.TrimSpace(string(out)))
			}
		}
	}
	if out, err := runStep("worktree", "prune"); err != nil {
		log.Printf("workspace: cleanup prune %s: %v (%s)", repo, err, strings.TrimSpace(string(out)))
	}
	if deleteBranch {
		checkCtx, cancel := context.WithTimeout(baseCtx, 30*time.Second)
		exists := BranchExists(checkCtx, repo, branch)
		cancel()
		if exists {
			if out, err := runStep("branch", "-D", branch); err != nil {
				log.Printf("workspace: cleanup branch %s: %v (%s)", branch, err, strings.TrimSpace(string(out)))
			}
		}
	}
}

// RemoveWorktree deletes the worktree at dir. Unless force is set, one with
// uncommitted changes is kept and ErrDirtyWorktree is returned.
func RemoveWorktree(ctx context.Context, dir string, force bool) error {
	if !force {
		dirty, err := Dirty(ctx, dir)
		if err != nil {
			return err
		}
		if dirty {
			return ErrDirtyWorktree
		}
	}
	workDir := mainRepoDir(ctx, dir)
	if workDir == "" || filepath.Clean(workDir) == filepath.Clean(dir) {
		workDir = filepath.Dir(dir)
	}
	_, err := Run(ctx, workDir, "worktree", "remove", "--force", dir)
	return err
}

// mainRepoDir returns the main repository root for a worktree dir so git
// commands that delete dir do not run with dir as their working directory.
func mainRepoDir(ctx context.Context, dir string) string {
	if common, err := Output(ctx, dir, "rev-parse", "--path-format=absolute", "--git-common-dir"); err == nil && common != "" {
		if filepath.Base(common) == ".git" {
			return filepath.Dir(common)
		}
		return common
	}
	if root := RepoRoot(ctx, dir); root != "" && filepath.Clean(root) != filepath.Clean(dir) {
		return root
	}
	return filepath.Dir(dir)
}

// IsLinkedWorktree says whether dir, named after id, is a linked worktree: a
// custom location Dory names after the thread, with a .git file where a
// checkout has a folder.
func IsLinkedWorktree(dir, id string) bool {
	st, err := os.Stat(filepath.Join(dir, ".git"))
	return filepath.Base(dir) == id && err == nil && !st.IsDir()
}

// Dirty says whether dir has changes that are not committed.
func Dirty(ctx context.Context, dir string) (bool, error) {
	out, err := Run(ctx, dir, "status", "--porcelain")
	return len(strings.TrimSpace(string(out))) > 0, err
}

// CurrentBranch is the branch dir is on, or "" on a detached HEAD.
func CurrentBranch(ctx context.Context, dir string) (string, error) {
	return Output(ctx, dir, "branch", "--show-current")
}

// Branches is what a new thread can start from in a checkout.
type Branches struct {
	Current  string   `json:"current"`
	Default  string   `json:"default,omitempty"`
	Branches []string `json:"branches"`
}

// HasOrigin reports whether repo has a remote named origin.
func HasOrigin(ctx context.Context, dir string) bool {
	if dir == "" {
		return false
	}
	_, err := Run(ctx, dir, "remote", "get-url", "origin")
	return err == nil
}

// syncIdleTimeout is the maximum time SyncOrigin waits without any output from
// git before cancelling the fetch. Tests may override it.
var syncIdleTimeout = 2 * time.Minute

var urlCredsRe = regexp.MustCompile(`([a-zA-Z][a-zA-Z0-9+.-]*://)([^/@\s]+)@`)

func sanitizeGitDetail(s string) string {
	return urlCredsRe.ReplaceAllString(strings.TrimSpace(s), "${1}***@")
}

// SyncOrigin fetches origin with progress output and no total timeout,
// cancelling only if git produces no output for syncIdleTimeout or ctx is
// cancelled.
func SyncOrigin(ctx context.Context, dir string) error {
	return syncOriginWithIdle(ctx, dir, syncIdleTimeout)
}

func runSyncOriginWithIdle(ctx context.Context, dir string, idle time.Duration) error {
	cmdCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	cmd := gitCommand(cmdCtx, dir, "fetch", "--prune", "--progress", "origin")
	var (
		mu       sync.Mutex
		buf      bytes.Buffer
		timedOut bool
	)
	activity := make(chan struct{}, 1)
	w := &idleCaptureWriter{
		mu:       &mu,
		buf:      &buf,
		limit:    64 << 10,
		activity: activity,
	}
	cmd.Stdout = w
	cmd.Stderr = w

	done := make(chan struct{})
	go func() {
		timer := time.NewTimer(idle)
		defer timer.Stop()
		for {
			select {
			case <-done:
				return
			case <-activity:
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				timer.Reset(idle)
			case <-timer.C:
				mu.Lock()
				timedOut = true
				mu.Unlock()
				cancel()
				return
			}
		}
	}()

	err := cmd.Run()
	close(done)
	if err == nil || errors.Is(err, exec.ErrWaitDelay) {
		return nil
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	mu.Lock()
	wasTimeout := timedOut
	detail := sanitizeGitDetail(buf.String())
	mu.Unlock()
	if wasTimeout {
		if detail == "" {
			detail = "sin respuesta de origin"
		}
		return apperr.New(apperr.SyncFailed, "git fetch timed out without output").With("detail", detail)
	}
	if detail == "" {
		detail = sanitizeGitDetail(err.Error())
	}
	return apperr.New(apperr.SyncFailed, "git fetch origin failed").With("detail", detail)
}

type idleCaptureWriter struct {
	mu       *sync.Mutex
	buf      *bytes.Buffer
	limit    int
	activity chan struct{}
}

func (w *idleCaptureWriter) Write(p []byte) (int, error) {
	if len(p) > 0 {
		w.mu.Lock()
		if w.buf.Len() < w.limit {
			rem := w.limit - w.buf.Len()
			if len(p) > rem {
				w.buf.Write(p[:rem])
			} else {
				w.buf.Write(p)
			}
		}
		w.mu.Unlock()
		select {
		case w.activity <- struct{}{}:
		default:
		}
	}
	return len(p), nil
}

// FetchOrigin updates remote-tracking refs from origin with a short timeout.
func FetchOrigin(ctx context.Context, dir string) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	_, err := Run(ctx, dir, "fetch", "--prune", "--quiet", "origin")
	return err
}

// ListBranches lists the local and origin remote branches of dir, the latest
// commit first, with local branches taking precedence over remote ones.
func ListBranches(ctx context.Context, dir string) Branches {
	out := Branches{Branches: []string{}}
	if b, err := CurrentBranch(ctx, dir); err == nil {
		out.Current = b
	}
	seen := map[string]struct{}{}
	if b, err := Output(ctx, dir, "for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads"); err == nil {
		for _, line := range strings.Split(b, "\n") {
			if line != "" {
				seen[line] = struct{}{}
				out.Branches = append(out.Branches, line)
			}
		}
	}
	if b, err := Output(ctx, dir, "for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/remotes/origin"); err == nil {
		for _, line := range strings.Split(b, "\n") {
			name, ok := strings.CutPrefix(line, "origin/")
			if !ok || name == "" || name == "HEAD" {
				continue
			}
			if _, dup := seen[name]; dup {
				continue
			}
			seen[name] = struct{}{}
			out.Branches = append(out.Branches, name)
		}
	}
	if ref, err := Output(ctx, dir, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"); err == nil {
		if name := strings.TrimPrefix(ref, "origin/"); name != "" {
			if _, ok := seen[name]; ok {
				out.Default = name
			}
		}
	}
	return out
}

// SwitchBranch moves a checkout to branch. Git refuses when local changes
// would be lost; its message is returned as is.
func SwitchBranch(ctx context.Context, dir, branch string) error {
	if ListBranches(ctx, dir).Current == branch {
		return nil
	}
	if out, err := Run(ctx, dir, "switch", branch); err != nil {
		return apperr.Newf(apperr.BranchSwitchFailed, "git switch %s failed", branch).With("branch", branch).With("detail", strings.TrimSpace(string(out)))
	}
	return nil
}

// Worktree is a worktree of a repository.
type Worktree struct {
	Path    string `json:"path"`
	Branch  string `json:"branch"`
	Threads int    `json:"threads"`
	Working int    `json:"working"`
}

// Worktrees lists the worktrees of the repository at repo, without the main
// checkout.
func Worktrees(ctx context.Context, repo string) []Worktree {
	out := []Worktree{}
	b, err := Output(ctx, repo, "worktree", "list", "--porcelain")
	if err != nil {
		return out
	}
	for i, block := range strings.Split(b, "\n\n") {
		if i == 0 {
			continue // the main checkout
		}
		var w Worktree
		for _, line := range strings.Split(block, "\n") {
			if p, ok := strings.CutPrefix(line, "worktree "); ok {
				w.Path = p
			} else if br, ok := strings.CutPrefix(line, "branch "); ok {
				w.Branch = strings.TrimPrefix(br, "refs/heads/")
			}
		}
		if w.Path != "" {
			out = append(out, w)
		}
	}
	return out
}

// DefaultBranch is the branch origin points HEAD to, or main.
func DefaultBranch(ctx context.Context, repo string) string {
	if b, err := Output(ctx, repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"); err == nil {
		return strings.TrimPrefix(b, "origin/")
	}
	return "main"
}

// Pull fast-forwards branch in dir from its upstream. It does nothing when dir
// is on another branch or has no upstream, and returns ErrDirtyWorktree when
// it has uncommitted changes.
func Pull(ctx context.Context, dir, branch string) error {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	text := func(args ...string) (string, error) {
		out, err := Run(ctx, dir, args...)
		return strings.TrimSpace(string(out)), err
	}
	if cur, err := text("rev-parse", "--abbrev-ref", "HEAD"); err != nil || cur != branch {
		return nil
	}
	if _, err := text("rev-parse", "--abbrev-ref", "@{u}"); err != nil {
		return nil
	}
	if dirty, err := Dirty(ctx, dir); err != nil {
		return err
	} else if dirty {
		return ErrDirtyWorktree
	}
	if out, err := text("fetch", "--quiet"); err != nil {
		return errors.New(out)
	}
	// Dirty again after the fetch would make the merge refuse; --ff-only never
	// creates a merge commit.
	if out, err := text("merge", "--ff-only", "--quiet", "@{u}"); err != nil {
		return errors.New(out)
	}
	return nil
}

type branchRelation int

const (
	branchEqual branchRelation = iota
	branchBehind
	branchAhead
	branchDiverged
)

func originRelation(ctx context.Context, repo, branch string) branchRelation {
	local, err1 := Output(ctx, repo, "rev-parse", "refs/heads/"+branch)
	remote, err2 := Output(ctx, repo, "rev-parse", "refs/remotes/origin/"+branch)
	if err1 != nil || err2 != nil || local == remote {
		return branchEqual
	}
	if _, err := Run(ctx, repo, "merge-base", "--is-ancestor", local, remote); err == nil {
		return branchBehind
	}
	if _, err := Run(ctx, repo, "merge-base", "--is-ancestor", remote, local); err == nil {
		return branchAhead
	}
	return branchDiverged
}
