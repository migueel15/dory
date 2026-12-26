package app

import (
	"context"
	"errors"
	"log"
	"path/filepath"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/i18n"
	"github.com/migueel15/dory/internal/runtime"
	"github.com/migueel15/dory/internal/workspace"
)

var ErrRepositoryNotCloned = apperr.New(apperr.RepositoryNotClone, "the repository is not cloned on this node")

// RepositoryCheckout resolves an explicit repository, project folder or default checkout.
// Only projects without either use a scratch directory.
func RepositoryCheckout(ctx context.Context, store RepositoryStore, project *string, repo string) (string, string, error) {
	if repo == "" && project != nil {
		path, err := store.ProjectPath(ctx, *project)
		if err != nil {
			return "", "", err
		}
		if path != "" {
			return "", path, nil
		}
		repo, err = store.ProjectRepository(ctx, *project)
		if err != nil {
			return "", "", err
		}
	}
	if repo == "" {
		return "", "", nil
	}
	path, err := store.RepositoryPath(ctx, repo)
	if errors.Is(err, data.ErrNotFound) || (err == nil && path == "") {
		err = ErrRepositoryNotCloned
	}
	return repo, path, err
}

type preparedWorkspace struct {
	dir, base, root      string
	repo, branch         string
	added, createdBranch bool
	combinedTitle        bool
	prepare              func(context.Context) (dir, branch string, err error)
}

func (s *Threads) prepareWorkspace(ctx context.Context, t *data.Thread, in CreateThread, repo string, defaults ThreadSettings) (preparedWorkspace, error) {
	return s.prepareWorkspaceMode(ctx, t, in, repo, defaults, false)
}

func (s *Threads) prepareWorkspaceMode(ctx context.Context, t *data.Thread, in CreateThread, repo string, defaults ThreadSettings, deferNew bool) (preparedWorkspace, error) {
	out := preparedWorkspace{dir: repo, base: in.BaseBranch, repo: repo}
	if in.ParentID != nil && in.Inherit != nil && in.Inherit.ID == *in.ParentID && in.Inherit.NodeID == s.Node &&
		sameProject(t.ProjectID, in.Inherit.ProjectID) && in.RepositoryID == "" && in.WorktreePath == "" && in.Worktree != nil && !*in.Worktree && in.Branch == "" && in.BaseBranch == "" {
		parent, err := s.Store.Thread(ctx, *in.ParentID)
		if err != nil {
			return out, err
		}
		if parent.NodeID == s.Node && sameProject(t.ProjectID, parent.ProjectID) {
			out.dir, err = s.Runtime.Dir(ctx, parent.ID)
			t.Branch = parent.Branch
			out.base = s.worktreeBase(ctx, repo, out.dir)
			return out, err
		}
	}
	if in.WorktreePath != "" && repo != "" {
		for _, wt := range s.Workspace.Worktrees(ctx, repo) {
			if wt.Path == in.WorktreePath {
				out.dir, t.Branch = wt.Path, wt.Branch
				out.base = s.worktreeBase(ctx, repo, out.dir)
				return out, nil
			}
		}
	}
	if in.WorktreePath != "" {
		return out, apperr.New(apperr.UnknownWorktree, "the worktree does not belong to the project's repository")
	}
	newWorktree := repo != "" && in.Branch == "" && (defaults.DefaultWorkspace == "worktree" || in.ParentID != nil)
	if in.Worktree != nil {
		newWorktree = *in.Worktree
	}
	if !newWorktree {
		if t.Branch != "" && repo != "" {
			if err := s.Workspace.SwitchBranch(ctx, repo, t.Branch); err != nil {
				if errors.Is(err, apperr.New(apperr.BranchSwitchFailed, "")) {
					return out, err
				}
				return out, apperr.Wrap(apperr.BranchSwitchFailed, err, "could not switch checkout branch").With("branch", t.Branch)
			}
		}
		// The thread keeps the branch of the checkout so it is pulled now and
		// by the maintenance loop.
		if t.Branch == "" && repo != "" {
			if b, err := workspace.CurrentBranch(ctx, repo); err == nil && b != "HEAD" {
				t.Branch = b
			}
		}
		return out, nil
	}
	if repo == "" {
		return out, data.ErrInvalid.Msgf("worktree needs a repository path")
	}
	if out.base == "" && t.Branch == "" {
		if def := s.Workspace.DefaultBranch(ctx, repo); def != "" && (s.Workspace.BranchExists(ctx, repo, def) || workspace.RemoteBranchExists(ctx, repo, def)) {
			out.base = def
		}
	}
	root := strings.TrimSpace(defaults.WorktreeRoot)
	if root == "" {
		root = filepath.Join(s.DataDir, "worktrees")
	} else {
		var err error
		root, err = expandHome(root)
		if err != nil {
			return out, err
		}
	}
	var slug string
	if t.ProjectID != nil && *t.ProjectID != "" {
		if ps, err := s.Store.ProjectSlug(ctx, *t.ProjectID); err == nil {
			slug = strings.TrimSpace(ps)
		}
	}
	if slug != "" {
		out.dir = filepath.Join(root, slug, t.ID)
	} else {
		out.dir = filepath.Join(root, t.ID)
	}
	out.root = out.dir
	if deferNew {
		threadID, provider, title, initialBranch := t.ID, t.Provider, t.Title, t.Branch
		worktreeDir, base := out.dir, out.base
		out.branch = initialBranch
		combined := out.branch == "" && canCombineTitleBranch(s.Namer, defaults) &&
			strings.TrimSpace(in.Title) == "" && strings.TrimSpace(in.Text) != ""
		out.combinedTitle = combined
		// If Stop interrupts the copy, the next message resumes it in the
		// same worktree. Never add a second branch or remove user files.
		branch, generatedTitle := initialBranch, ""
		var added, createdBranch bool
		out.prepare = func(pctx context.Context) (string, string, error) {
			if branch == "" {
				combinedDone := false
				if combined {
					if namer, ok := s.Namer.(ModelBranchNamer); ok {
						if newTitle, newBranch, ok := namer.Combined(pctx, defaults.BranchMode, defaults.BranchNaming, BranchContext{
							Title: title,
							Text:  in.Text,
						}); ok {
							branch = uniqueBranch(pctx, func(ctx context.Context, name string) bool {
								return s.Workspace.BranchExists(ctx, repo, name)
							}, newBranch)
							generatedTitle, combinedDone = newTitle, true
						}
					}
				}
				if pctx.Err() != nil {
					branch = SimpleBranch(title)
					return "", "", pctx.Err()
				}
				if !combinedDone {
					if combined {
						go s.generateTitle(context.WithoutCancel(pctx), data.Thread{ID: threadID, Title: title}, in.Text, defaults.TitleModel)
					}
					branch = ResolveBranchName(pctx, s.Namer, defaults.BranchMode, defaults.BranchNaming, BranchContext{
						Title: title,
						Text:  in.Text,
					}, func(ctx context.Context, name string) bool {
						return s.Workspace.BranchExists(ctx, repo, name)
					})
				}
			}
			if !added {
				if err := pctx.Err(); err != nil {
					return "", "", err
				}
				syncBase := defaults.SyncBase && !in.SkipSync && !runtime.SkipSyncFromContext(pctx)
				wtCtx := workspace.WithSyncHook(pctx, func(syncBranch string) {
					runtime.ReportPrepPhase(pctx, "syncing", syncBranch)
				})
				wtRes, err := s.Workspace.AddWorktree(wtCtx, repo, worktreeDir, branch, base, syncBase)
				runtime.ReportPrepPhase(pctx, "", "")
				if err != nil {
					return "", "", err
				}
				createdBranch = wtRes.CreatedBranch
				added = true
				s.emitDivergedNotice(pctx, threadID, wtRes)
			}
			stepCtx, stepCancel := context.WithTimeout(pctx, workspace.PrepareTimeout)
			defer stepCancel()
			undo := preparedWorkspace{root: worktreeDir, repo: repo, branch: branch, added: true, createdBranch: createdBranch}
			if defaults.IncludeIgnored {
				if _, copyErr := s.Workspace.CopyIncluded(stepCtx, repo, worktreeDir); copyErr != nil {
					log.Printf("threads: copy included files to worktree %s: %v", worktreeDir, copyErr)
				}
			}
			if err := stepCtx.Err(); err != nil {
				return "", "", err
			}
			if err := s.Runtime.RebindWorkspace(stepCtx, threadID, provider, worktreeDir, base); err != nil {
				if stepCtx.Err() != nil {
					return "", "", err
				}
				return "", "", errors.Join(err, s.undoWorkspace(stepCtx, undo))
			}
			fields := data.Fields{}
			if branch != initialBranch {
				fields["branch"] = branch
			}
			if generatedTitle != "" {
				if current, err := s.Store.Thread(stepCtx, threadID); err == nil && current.Title == title {
					fields["title"] = generatedTitle
				}
			}
			if len(fields) > 0 {
				if _, err := s.Store.PatchThread(stepCtx, threadID, fields); err != nil {
					log.Printf("threads: patch deferred workspace %s: %v", threadID, err)
				}
			}
			return worktreeDir, branch, nil
		}
		return out, nil
	}
	if t.Branch == "" {
		t.Branch = ResolveBranchName(ctx, s.Namer, defaults.BranchMode, defaults.BranchNaming, BranchContext{
			Title: t.Title,
			Text:  in.Text,
		}, func(ctx context.Context, name string) bool {
			return s.Workspace.BranchExists(ctx, repo, name)
		})
	}
	out.branch = t.Branch
	syncBase := defaults.SyncBase && !in.SkipSync
	wtRes, err := s.Workspace.AddWorktree(ctx, repo, out.dir, t.Branch, out.base, syncBase)
	out.createdBranch = wtRes.CreatedBranch
	out.added = err == nil
	if out.added {
		s.emitDivergedNotice(ctx, t.ID, wtRes)
	}
	// Copying the ignored files must never break the new worktree: a failure is
	// only logged.
	if out.added && defaults.IncludeIgnored {
		if _, copyErr := s.Workspace.CopyIncluded(ctx, repo, out.dir); copyErr != nil {
			log.Printf("threads: copy included files to worktree %s: %v", out.dir, copyErr)
		}
	}
	return out, err
}

func (s *Threads) emitDivergedNotice(ctx context.Context, threadID string, res workspace.WorktreeResult) {
	if s.Notices == nil {
		return
	}
	if res.DivergedBase != "" {
		s.Notices.Emit(ctx, "branch.not_synced", threadID, "",
			i18n.Textf("push.branch.diverged_base.body", res.DivergedBase, res.DivergedBase, res.DivergedBase),
			"/threads/"+threadID)
	}
	if res.DivergedBranch != "" {
		s.Notices.Emit(ctx, "branch.not_synced", threadID, "",
			i18n.Textf("push.branch.diverged_existing.body", res.DivergedBranch, res.DivergedBranch),
			"/threads/"+threadID)
	}
}

func (s *Threads) worktreeBase(ctx context.Context, repo, dir string) string {
	if use, err := s.Runtime.WorktreeUse(ctx, dir, ""); err == nil && use.BaseBranch != "" {
		return use.BaseBranch
	}
	if repo != "" {
		return s.Workspace.DefaultBranch(ctx, repo)
	}
	return ""
}

func (s *Threads) undoWorkspace(ctx context.Context, prepared preparedWorkspace) error {
	if !prepared.added {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	if err := s.Workspace.RemoveWorktree(ctx, prepared.root, true); err != nil {
		return err
	}
	if prepared.createdBranch {
		return s.Workspace.DeleteBranch(ctx, prepared.repo, prepared.branch)
	}
	return nil
}

func sameProject(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// prepareFolder separates the process cwd from the checkout used by Git.
func (s *Threads) prepareFolder(ctx context.Context, t *data.Thread, in CreateThread, dir string, defaults ThreadSettings) (preparedWorkspace, error) {
	return s.prepareFolderMode(ctx, t, in, dir, defaults, false)
}

func (s *Threads) prepareFolderMode(ctx context.Context, t *data.Thread, in CreateThread, dir string, defaults ThreadSettings, deferNew bool) (preparedWorkspace, error) {
	root := workspace.RepoRoot(ctx, dir)
	if root == "" || !workspace.HasCommit(ctx, root) {
		if in.WorktreePath != "" || in.Branch != "" || (in.Worktree != nil && *in.Worktree) {
			return preparedWorkspace{}, data.ErrInvalid.Msgf("branches and worktrees require a Git commit")
		}
		return preparedWorkspace{dir: dir}, nil
	}
	source, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return preparedWorkspace{}, err
	}
	out, err := s.prepareWorkspaceMode(ctx, t, in, root, defaults, deferNew)
	if err != nil {
		return out, err
	}
	if out.dir == root {
		if _, err := workspace.ProjectDirectory(root, source, root); err != nil {
			return out, err
		}
		out.dir = dir
		return out, nil
	}
	if out.prepare != nil {
		basePrepare := out.prepare
		threadID, provider, base := t.ID, t.Provider, out.base
		out.prepare = func(pctx context.Context) (string, string, error) {
			worktreeDir, branch, err := basePrepare(pctx)
			if err != nil {
				return "", "", err
			}
			cwd, err := workspace.ProjectDirectory(root, source, worktreeDir)
			if err != nil {
				return "", "", err
			}
			if cwd != worktreeDir {
				if err := s.Runtime.RebindWorkspace(pctx, threadID, provider, cwd, base); err != nil {
					return "", "", err
				}
			}
			return cwd, branch, nil
		}
		return out, nil
	}
	// Inherited sessions already have the parent's exact working directory.
	if !out.added && in.WorktreePath == "" {
		return out, nil
	}
	cwd, err := workspace.ProjectDirectory(root, source, out.dir)
	if err != nil {
		return out, errors.Join(err, s.undoWorkspace(ctx, out))
	}
	out.dir = cwd
	return out, nil
}
