package workspace

import (
	"archive/tar"
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
)

// GitTransfer is the portable snapshot of a thread's git state: its branch,
// local commits not on origin, staged/unstaged patches and untracked files.
type GitTransfer struct {
	Head          string `json:"head"`
	Branch        string `json:"branch"`
	BaseBranch    string `json:"base_branch"`
	IsWorktree    bool   `json:"is_worktree"`
	Bundle        []byte `json:"bundle,omitempty"`
	StagedPatch   []byte `json:"staged_patch,omitempty"`
	UnstagedPatch []byte `json:"unstaged_patch,omitempty"`
	UntrackedTar  []byte `json:"untracked_tar,omitempty"`
}

// ImportGitResult describes where the migrated repository state was placed on
// the target node.
type ImportGitResult struct {
	WorktreePath       string
	Branch             string
	CreatedWorktree    bool
	IsolatedDueToDirty bool
	DerivedBranch      bool
}

// ImportGitOptions controls conflict resolution when importing git state.
type ImportGitOptions struct {
	// BranchConflict is "", "remove_worktree", or "new_branch".
	BranchConflict string
}

func isWorktreeDir(ctx context.Context, dir string) bool {
	if dir == "" {
		return false
	}
	gitDir, err1 := Output(ctx, dir, "rev-parse", "--git-dir")
	commonDir, err2 := Output(ctx, dir, "rev-parse", "--git-common-dir")
	if err1 != nil || err2 != nil || gitDir == "" || commonDir == "" {
		return false
	}
	if !filepath.IsAbs(gitDir) {
		gitDir = filepath.Join(dir, gitDir)
	}
	if !filepath.IsAbs(commonDir) {
		commonDir = filepath.Join(dir, commonDir)
	}
	return filepath.Clean(gitDir) != filepath.Clean(commonDir)
}

// ExportGitState captures the branch, local commits, staged/unstaged changes
// and untracked (non-ignored) files of dir.
func ExportGitState(ctx context.Context, dir, baseBranch string) (*GitTransfer, error) {
	if dir == "" {
		return nil, apperr.New(apperr.Invalid, "workspace directory is empty")
	}
	head, err := Output(ctx, dir, "rev-parse", "HEAD")
	if err != nil || head == "" {
		return nil, apperr.Wrap(apperr.Invalid, err, "cannot read HEAD")
	}
	branch, _ := CurrentBranch(ctx, dir)
	tr := &GitTransfer{
		Head:       head,
		Branch:     branch,
		BaseBranch: baseBranch,
		IsWorktree: isWorktreeDir(ctx, dir),
	}

	// Bundle local commits not yet on origin (or all commits if there is no origin).
	bundle, err := createCommitBundle(ctx, dir, head)
	if err != nil {
		return nil, err
	}
	tr.Bundle = bundle

	// Staged changes.
	staged, err := gitCommand(ctx, dir, "diff", "--cached", "--binary").Output()
	if err != nil {
		return nil, apperr.Wrap(apperr.Invalid, err, "cannot export staged changes")
	}
	tr.StagedPatch = staged

	// Unstaged changes.
	unstaged, err := gitCommand(ctx, dir, "diff", "--binary").Output()
	if err != nil {
		return nil, apperr.Wrap(apperr.Invalid, err, "cannot export unstaged changes")
	}
	tr.UnstagedPatch = unstaged

	// Untracked (non-ignored) files.
	untracked, err := tarUntracked(ctx, dir)
	if err != nil {
		return nil, err
	}
	tr.UntrackedTar = untracked

	return tr, nil
}

func createCommitBundle(ctx context.Context, dir, head string) ([]byte, error) {
	remotes, _ := Output(ctx, dir, "for-each-ref", "--format=%(refname)", "refs/remotes/origin")
	hasOrigin := strings.TrimSpace(remotes) != ""

	var args []string
	if hasOrigin {
		count, err := Output(ctx, dir, "rev-list", "--count", head, "--not", "--remotes=origin")
		if err == nil && count == "0" {
			return nil, nil
		}
		args = []string{"bundle", "create", "", "HEAD", "--not", "--remotes=origin"}
	} else {
		args = []string{"bundle", "create", "", "HEAD"}
	}

	tmp, err := os.CreateTemp("", "dory-migrate-*.bundle")
	if err != nil {
		return nil, err
	}
	tmpPath := tmp.Name()
	tmp.Close()
	os.Remove(tmpPath)
	defer os.Remove(tmpPath)

	args[2] = tmpPath
	if out, err := Run(ctx, dir, args...); err != nil {
		return nil, apperr.Wrap(apperr.Invalid, err, "cannot create git bundle").With("detail", strings.TrimSpace(string(out)))
	}
	return os.ReadFile(tmpPath)
}

func tarUntracked(ctx context.Context, dir string) ([]byte, error) {
	out, err := gitCommand(ctx, dir, "ls-files", "--others", "--exclude-standard", "-z").Output()
	if err != nil {
		return nil, apperr.Wrap(apperr.Invalid, err, "cannot list untracked files")
	}
	if len(out) == 0 {
		return nil, nil
	}
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for _, raw := range bytes.Split(out, []byte{0}) {
		rel := string(raw)
		if rel == "" {
			continue
		}
		full := filepath.Join(dir, filepath.FromSlash(rel))
		info, err := os.Lstat(full)
		if err != nil {
			continue
		}
		var link string
		if info.Mode()&os.ModeSymlink != 0 {
			link, err = os.Readlink(full)
			if err != nil {
				return nil, err
			}
		}
		hdr, err := tar.FileInfoHeader(info, link)
		if err != nil {
			return nil, err
		}
		hdr.Name = rel
		if err := tw.WriteHeader(hdr); err != nil {
			return nil, err
		}
		if info.Mode().IsRegular() {
			f, err := os.Open(full)
			if err != nil {
				return nil, err
			}
			_, copyErr := io.Copy(tw, f)
			f.Close()
			if copyErr != nil {
				return nil, copyErr
			}
		}
	}
	if err := tw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// branchCheckedOutIn returns the worktree path where branch is checked out, or "".
func branchCheckedOutIn(ctx context.Context, repo, branch string) string {
	if branch == "" {
		return ""
	}
	out, err := Output(ctx, repo, "worktree", "list", "--porcelain")
	if err != nil {
		return ""
	}
	target := "refs/heads/" + branch
	var currentWT string
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "worktree ") {
			currentWT = strings.TrimPrefix(line, "worktree ")
		} else if line == "branch "+target {
			return currentWT
		} else if line == "" {
			currentWT = ""
		}
	}
	return ""
}

func nextDerivedBranch(ctx context.Context, repo, base string) string {
	candidate := base + "-migrated"
	if !BranchExists(ctx, repo, candidate) && branchCheckedOutIn(ctx, repo, candidate) == "" {
		return candidate
	}
	for i := 2; i < 100; i++ {
		c := fmt.Sprintf("%s-migrated-%d", base, i)
		if !BranchExists(ctx, repo, c) && branchCheckedOutIn(ctx, repo, c) == "" {
			return c
		}
	}
	return candidate
}

// ImportGitState restores a GitTransfer into repoDir (or a new worktree under
// worktreeDir). If the source was not a worktree and repoDir has uncommitted
// changes, it automatically creates an isolated worktree and sets
// IsolatedDueToDirty = true.
func ImportGitState(ctx context.Context, repoDir, worktreeDir string, state *GitTransfer, opts ...ImportGitOptions) (*ImportGitResult, error) {
	if state == nil || state.Head == "" {
		return nil, apperr.New(apperr.Invalid, "missing git state")
	}
	var branchConflict string
	if len(opts) > 0 {
		branchConflict = opts[0].BranchConflict
	}

	// 1. Ensure commit objects are present in repoDir.
	if _, err := Run(ctx, repoDir, "cat-file", "-e", state.Head+"^{commit}"); err != nil {
		_ = FetchOrigin(ctx, repoDir)
	}
	if len(state.Bundle) > 0 {
		tmp, err := os.CreateTemp("", "dory-import-*.bundle")
		if err != nil {
			return nil, err
		}
		tmpPath := tmp.Name()
		if _, err := tmp.Write(state.Bundle); err != nil {
			tmp.Close()
			os.Remove(tmpPath)
			return nil, err
		}
		tmp.Close()
		defer os.Remove(tmpPath)

		if out, err := Run(ctx, repoDir, "bundle", "unbundle", tmpPath); err != nil {
			return nil, apperr.Wrap(apperr.Invalid, err, "cannot unbundle git commits").With("detail", strings.TrimSpace(string(out)))
		}
	}
	if _, err := Run(ctx, repoDir, "cat-file", "-e", state.Head+"^{commit}"); err != nil {
		return nil, apperr.Wrap(apperr.Invalid, err, "migrated commit not found in target repository")
	}

	// 2. Decide whether to create a linked worktree or use repoDir directly.
	createWT := state.IsWorktree
	isolatedDirty := false
	if !createWT {
		dirty, err := Dirty(ctx, repoDir)
		if err != nil {
			return nil, err
		}
		if dirty {
			createWT = true
			isolatedDirty = true
		}
	}

	targetDir := repoDir
	targetBranch := state.Branch
	derivedBranch := false
	if createWT {
		if worktreeDir == "" {
			return nil, apperr.New(apperr.Invalid, "worktree directory is required")
		}
		if targetBranch != "" {
			if existing := branchCheckedOutIn(ctx, repoDir, targetBranch); existing != "" {
				canRemove := filepath.Clean(existing) != filepath.Clean(repoDir)
				switch branchConflict {
				case "remove_worktree":
					if canRemove {
						if err := RemoveWorktree(ctx, existing, true); err != nil {
							return nil, apperr.Wrap(apperr.Invalid, err, "no se pudo eliminar el worktree existente en destino")
						}
					} else {
						dirty, err := Dirty(ctx, repoDir)
						if err != nil {
							return nil, err
						}
						if dirty {
							return nil, apperr.Newf(apperr.DirtyWorktree, "el repositorio principal en destino tiene cambios sin commitear en %q; usa una rama derivada", targetBranch)
						}
						if out, err := Run(ctx, repoDir, "checkout", "--detach"); err != nil {
							return nil, apperr.Wrap(apperr.Invalid, err, "no se pudo liberar la rama en el repositorio principal").With("detail", strings.TrimSpace(string(out)))
						}
					}
				case "new_branch":
					targetBranch = nextDerivedBranch(ctx, repoDir, targetBranch)
					derivedBranch = true
				default:
					mainDirty := false
					if !canRemove {
						mainDirty, _ = Dirty(ctx, repoDir)
					}
					return nil, apperr.Newf(apperr.Conflict, "la rama %q ya está abierta en otro worktree en el nodo destino", targetBranch).
						With("reason", "branch_in_use").
						With("branch", targetBranch).
						With("existing_path", existing).
						With("can_remove_worktree", canRemove).
						With("main_dirty", mainDirty)
				}
			}
		}
		if err := os.MkdirAll(filepath.Dir(worktreeDir), 0o755); err != nil {
			return nil, err
		}
		var args []string
		if targetBranch != "" {
			if BranchExists(ctx, repoDir, targetBranch) {
				if out, err := Run(ctx, repoDir, "branch", "-f", targetBranch, state.Head); err != nil {
					return nil, apperr.Wrap(apperr.Invalid, err, "cannot update branch").With("detail", strings.TrimSpace(string(out)))
				}
				args = []string{"worktree", "add", worktreeDir, targetBranch}
			} else {
				args = []string{"worktree", "add", "-b", targetBranch, worktreeDir, state.Head}
			}
		} else {
			args = []string{"worktree", "add", "--detach", worktreeDir, state.Head}
		}
		if out, err := Run(ctx, repoDir, args...); err != nil {
			return nil, apperr.Wrap(apperr.Invalid, err, "cannot create worktree").With("detail", strings.TrimSpace(string(out)))
		}
		targetDir = worktreeDir
	} else {
		var args []string
		if targetBranch != "" {
			args = []string{"checkout", "-B", targetBranch, state.Head}
		} else {
			args = []string{"checkout", "--detach", state.Head}
		}
		if out, err := Run(ctx, repoDir, args...); err != nil {
			return nil, apperr.Wrap(apperr.Invalid, err, "cannot checkout branch").With("detail", strings.TrimSpace(string(out)))
		}
	}

	rollback := func() {
		if createWT {
			_ = RemoveWorktree(ctx, worktreeDir, true)
		}
	}

	// 3. Apply staged, unstaged, and untracked changes.
	if len(state.StagedPatch) > 0 {
		cmd := gitCommand(ctx, targetDir, "apply", "--index", "--allow-empty")
		cmd.Stdin = bytes.NewReader(state.StagedPatch)
		if out, err := cmd.CombinedOutput(); err != nil {
			rollback()
			return nil, apperr.Wrap(apperr.Invalid, err, "cannot apply staged changes").With("detail", strings.TrimSpace(string(out)))
		}
	}
	if len(state.UnstagedPatch) > 0 {
		cmd := gitCommand(ctx, targetDir, "apply", "--allow-empty")
		cmd.Stdin = bytes.NewReader(state.UnstagedPatch)
		if out, err := cmd.CombinedOutput(); err != nil {
			rollback()
			return nil, apperr.Wrap(apperr.Invalid, err, "cannot apply unstaged changes").With("detail", strings.TrimSpace(string(out)))
		}
	}
	if len(state.UntrackedTar) > 0 {
		if err := extractUntracked(targetDir, state.UntrackedTar); err != nil {
			rollback()
			return nil, err
		}
	}

	return &ImportGitResult{
		WorktreePath:       targetDir,
		Branch:             targetBranch,
		CreatedWorktree:    createWT,
		IsolatedDueToDirty: isolatedDirty,
		DerivedBranch:      derivedBranch,
	}, nil
}

func extractUntracked(dir string, data []byte) error {
	tr := tar.NewReader(bytes.NewReader(data))
	cleanRoot := filepath.Clean(dir) + string(os.PathSeparator)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		rel := filepath.Clean(filepath.FromSlash(hdr.Name))
		if filepath.IsAbs(rel) || strings.HasPrefix(rel, "..") {
			return fmt.Errorf("invalid untracked path %q", hdr.Name)
		}
		dst := filepath.Join(dir, rel)
		if !strings.HasPrefix(dst, cleanRoot) {
			return fmt.Errorf("invalid untracked path %q", hdr.Name)
		}
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return err
		}
		switch hdr.Typeflag {
		case tar.TypeSymlink:
			_ = os.Remove(dst)
			if err := os.Symlink(hdr.Linkname, dst); err != nil {
				return err
			}
		case tar.TypeReg:
			f, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, os.FileMode(hdr.Mode)&0o777)
			if err != nil {
				return err
			}
			_, copyErr := io.Copy(f, tr)
			f.Close()
			if copyErr != nil {
				return copyErr
			}
		}
	}
}
