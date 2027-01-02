package app

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/domain/threadmode"
	"github.com/migueel15/dory/internal/mesh/peerapi"
	"github.com/migueel15/dory/internal/runtime"
	"github.com/migueel15/dory/internal/workspace"
)

// Spawn registers the delegation on the parent's node before starting the child
// and returns as soon as the child thread and its initial message are accepted,
// without waiting for Git worktree preparation or the provider to start.
func (s *Threads) Spawn(ctx context.Context, parentID string, in CreateThread) (data.Thread, runtime.Delegation, error) {
	var delegation runtime.Delegation
	parent, err := s.Store.Thread(ctx, parentID)
	if err != nil {
		return data.Thread{}, delegation, err
	}
	prompt := in.Text
	if strings.TrimSpace(prompt) == "" {
		return data.Thread{}, delegation, data.ErrInvalid.Msgf("the subagent needs a prompt")
	}
	if err := s.Runtime.CanSpawn(ctx, parent); err != nil {
		return data.Thread{}, delegation, err
	}
	if in.Node == "" || in.Node == "local" {
		in.Node = parent.NodeID
	}
	if in.ProjectID == nil {
		in.ProjectID = parent.ProjectID
	}
	if in.Title == "" {
		in.Title = shortTitle(prompt)
	}
	childID := in.ThreadID
	if childID == "" {
		childID = data.NewThreadID()
	} else if !data.ValidThreadID(childID) {
		return data.Thread{}, delegation, apperr.New(apperr.Invalid, "thread_id must be a UUID")
	}
	delegation, err = s.Runtime.RecordDelegation(ctx, parent.ID, childID, in.Node, in.Title)
	if err != nil {
		return data.Thread{}, delegation, err
	}
	in.ThreadID = childID
	in.ParentID, in.Inherit, in.Text = &parent.ID, &parent, prompt
	if runtime.IsCaptain(parent) {
		in.CaptainID = &parent.ID
	}
	child, err := s.Create(ctx, in)
	if err != nil {
		_ = s.Runtime.CancelOpenDelegations(context.WithoutCancel(ctx), parent.ID, childID)
		return child, delegation, err
	}
	if child.Title == "" {
		child.Title = in.Title
	}
	return child, delegation, nil
}

// Adopt registers a conversation already running in an external harness.
func (s *Threads) Adopt(ctx context.Context, e runtime.External, projectID *string) (data.Thread, error) {
	t := data.Thread{ID: data.NewThreadID(), NodeID: s.Node, ProjectID: projectID, Provider: e.Provider, Title: e.Title, Branch: e.Branch}
	return s.Runtime.RegisterExternal(ctx, t, e)
}

type ArchiveOptions struct {
	KeepWorktree bool
	// StrictInterrupt returns the error of stopping a running turn instead of
	// ignoring it, so a group archival reports which child could not be
	// stopped. It interrupts once, never twice.
	StrictInterrupt bool
	// ForceRemoveWorktree removes the thread's worktree even when
	// RemoveWorktreeOnArchive is disabled or the worktree is dirty (used by
	// explicit permanent deletion when the user confirms removing it).
	ForceRemoveWorktree bool
}

// Archive stops the thread on its owner and removes its clean worktree when
// configured. A dirty or shared worktree is left available for later use.
func (s *Threads) Archive(ctx context.Context, id string, opts ArchiveOptions) error {
	t, err := s.Store.Thread(ctx, id)
	if err != nil {
		return err
	}
	if t.NodeID != s.Node {
		if s.Peers == nil {
			return apperr.New(apperr.NodeOffline, "the node that runs this thread is not connected").With("thread", true)
		}
		return s.Peers.ArchiveThread(ctx, t.NodeID, id, opts.KeepWorktree)
	}
	if t.SideOf != nil {
		// The folder belongs to the host.
		opts.KeepWorktree, opts.ForceRemoveWorktree = true, false
	}
	// Side chats go with their host, and first: they would keep its worktree.
	sides, err := s.Store.SideThreads(ctx, id, false)
	if err != nil {
		return err
	}
	if opts.StrictInterrupt {
		for _, side := range sides {
			if s.threadActive(side) {
				return apperr.New(apperr.Busy, "a side chat of this thread is working; stop it first")
			}
		}
	}
	if opts.StrictInterrupt {
		if err := s.Runtime.Interrupt(ctx, id); err != nil {
			return err
		}
	} else {
		_ = s.Runtime.Interrupt(ctx, id)
	}
	if err := s.Store.ArchiveThread(ctx, id); err != nil {
		return err
	}
	// Archived after the host, so restoring it tells them from the ones the
	// user had archived before.
	for _, side := range sides {
		if err := s.Archive(ctx, side.ID, ArchiveOptions{KeepWorktree: true}); err != nil {
			return err
		}
	}
	s.clearPendingPrep(id)
	s.afterArchive(ctx, id, opts)
	return nil
}

// afterArchive is shared by manual and conditional, idle-only archival.
func (s *Threads) afterArchive(ctx context.Context, id string, opts ArchiveOptions) {
	removeWorktree := !opts.KeepWorktree && (opts.ForceRemoveWorktree || s.Settings.ThreadSettings().RemoveWorktreeOnArchive)
	forceRemove := opts.ForceRemoveWorktree
	bg := context.WithoutCancel(ctx)
	go func() {
		unlock := s.lockThread(id)
		defer unlock()
		// Re-check archived state in case the thread was restored while this
		// cleanup was queued.
		if t, err := s.Store.ThreadIncludingArchived(bg, id); err != nil || t.ArchivedAt == nil {
			return
		}
		s.Runtime.CloseThread(id)
		s.Runtime.DropSnapshots(bg, id)
		if err := s.Runtime.TrimArchivedEvents(bg, id); err != nil {
			log.Printf("threads: trim archived events %s: %v", id, err)
		}
		if removeWorktree {
			if err := s.Runtime.Remove(bg, id, forceRemove); err != nil && !errors.Is(err, workspace.ErrDirtyWorktree) && !errors.Is(err, runtime.ErrNotFound) {
				log.Printf("threads: remove worktree on archive %s: %v", id, err)
			}
		}
	}()
}

// Unarchive restores an archived thread on its owner node, recovering its
// working directory or worktree when needed so the next turn can run.
func (s *Threads) Unarchive(ctx context.Context, id string) (data.Thread, error) {
	unlock := s.lockThread(id)
	defer unlock()

	t, err := s.Store.ThreadIncludingArchived(ctx, id)
	if err != nil {
		return data.Thread{}, err
	}
	if t.ArchivedAt == nil {
		return t, nil
	}
	if t.NodeID != s.Node {
		return data.Thread{}, apperr.New(apperr.NodeOffline, "the thread must be restored on its owner node").With("thread", true)
	}
	var prepared preparedWorkspace
	if t.SideOf == nil {
		prepared, err = s.recoverWorkspaceOnUnarchive(ctx, t)
	} else if dir, _ := s.Runtime.Dir(ctx, t.ID); threadmode.ProfileFor(threadmode.Of(t.Mode)).Workspace {
		if info, statErr := os.Stat(dir); statErr != nil || !info.IsDir() {
			err = apperr.New(apperr.NotFound, "the shared folder no longer exists; restore the main thread first")
		}
	}
	if err != nil {
		return data.Thread{}, err
	}
	updated, err := s.Store.PatchThread(ctx, t.ID, data.Fields{
		"archived_at":      nil,
		"cycle_started_at": time.Now().UTC().Format(time.RFC3339Nano),
	})
	if err != nil {
		return data.Thread{}, errors.Join(err, s.undoWorkspace(ctx, prepared))
	}
	sides, err := s.Store.SideThreads(ctx, t.ID, true)
	if err != nil {
		return data.Thread{}, err
	}
	for _, side := range sides {
		if side.ArchivedAt != nil && *side.ArchivedAt >= *t.ArchivedAt {
			if _, err := s.Store.PatchThread(ctx, side.ID, data.Fields{"archived_at": nil}); err != nil {
				return data.Thread{}, err
			}
		}
	}
	return updated, nil
}

func (s *Threads) recoverWorkspaceOnUnarchive(ctx context.Context, t data.Thread) (preparedWorkspace, error) {
	if !threadmode.ProfileFor(threadmode.Of(t.Mode)).Workspace {
		return preparedWorkspace{}, nil
	}
	dir, dirErr := s.Runtime.Dir(ctx, t.ID)
	if dirErr == nil && dir != "" {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			return preparedWorkspace{}, nil
		}
		if isScratchDir(s.DataDir, dir) {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return preparedWorkspace{}, err
			}
			return preparedWorkspace{}, nil
		}
	}
	_, repo, err := RepositoryCheckout(ctx, s.Store, t.ProjectID, "")
	if err != nil {
		return preparedWorkspace{}, err
	}
	if repo == "" {
		if t.ProjectID == nil && t.Branch == "" {
			if dir != "" {
				if err := os.MkdirAll(dir, 0o755); err != nil {
					return preparedWorkspace{}, err
				}
			}
			return preparedWorkspace{}, nil
		}
		return preparedWorkspace{}, apperr.New(apperr.NotFound, "cannot restore thread: its working directory no longer exists and the project has no repository or folder configured")
	}
	root := workspace.RepoRoot(ctx, repo)
	if root == "" {
		if info, statErr := os.Stat(repo); statErr == nil && info.IsDir() {
			if err := s.Runtime.RebindWorkspace(ctx, t.ID, t.Provider, repo, ""); err != nil {
				return preparedWorkspace{}, err
			}
			return preparedWorkspace{}, nil
		}
		return preparedWorkspace{}, apperr.New(apperr.NotFound, "cannot restore thread: the project folder no longer exists")
	}
	if t.Branch == "" {
		return preparedWorkspace{}, apperr.New(apperr.Invalid, "cannot restore thread: its working directory no longer exists and it has no branch to recover from; start a new thread instead")
	}
	for _, wt := range s.Workspace.Worktrees(ctx, root) {
		if wt.Branch == t.Branch {
			return preparedWorkspace{}, apperr.New(apperr.Conflict,
				fmt.Sprintf("cannot restore thread: branch %q is already checked out at %s; switch branches there or start a new thread", t.Branch, wt.Path))
		}
	}
	localExists := s.Workspace.BranchExists(ctx, root, t.Branch)
	syncBase := false
	if !localExists {
		if workspace.HasOrigin(ctx, root) {
			if err := workspace.SyncOrigin(ctx, root); err != nil {
				if e := apperr.As(err); e != nil && e.Code == apperr.SyncFailed {
					return preparedWorkspace{}, e.With("branch", t.Branch)
				}
				return preparedWorkspace{}, err
			}
		}
		if !workspace.RemoteBranchExists(ctx, root, t.Branch) {
			return preparedWorkspace{}, apperr.New(apperr.NotFound,
				fmt.Sprintf("cannot restore thread: branch %q no longer exists locally or on origin; recreate the branch or start a new thread", t.Branch))
		}
		syncBase = true
	}
	defaults := s.Settings.ThreadSettings()
	targetDir := dir
	if targetDir == "" || !isManagedWorktreePath(s.DataDir, targetDir, t.ID) {
		targetDir, err = s.defaultWorktreeDir(ctx, t, defaults)
		if err != nil {
			return preparedWorkspace{}, err
		}
	}
	wtRes, err := s.Workspace.AddWorktree(ctx, root, targetDir, t.Branch, "", syncBase)
	if err != nil {
		if apperr.CodeOf(err) == apperr.SyncFailed {
			return preparedWorkspace{}, err
		}
		return preparedWorkspace{}, apperr.Wrap(apperr.Invalid, err, fmt.Sprintf("could not recover worktree for branch %q", t.Branch))
	}
	prepared := preparedWorkspace{
		dir:           targetDir,
		root:          targetDir,
		repo:          root,
		branch:        t.Branch,
		added:         true,
		createdBranch: wtRes.CreatedBranch,
	}
	if defaults.IncludeIgnored {
		if _, copyErr := s.Workspace.CopyIncluded(ctx, root, targetDir); copyErr != nil {
			log.Printf("threads: copy included files to worktree %s: %v", targetDir, copyErr)
		}
	}
	base := s.worktreeBase(ctx, root, targetDir)
	if err := s.Runtime.RebindWorkspace(ctx, t.ID, t.Provider, targetDir, base); err != nil {
		return preparedWorkspace{}, errors.Join(err, s.undoWorkspace(ctx, prepared))
	}
	return prepared, nil
}

func (s *Threads) defaultWorktreeDir(ctx context.Context, t data.Thread, defaults ThreadSettings) (string, error) {
	root := strings.TrimSpace(defaults.WorktreeRoot)
	if root == "" {
		root = filepath.Join(s.DataDir, "worktrees")
	} else {
		var err error
		root, err = expandHome(root)
		if err != nil {
			return "", err
		}
	}
	var slug string
	if t.ProjectID != nil && *t.ProjectID != "" {
		if ps, err := s.Store.ProjectSlug(ctx, *t.ProjectID); err == nil {
			slug = strings.TrimSpace(ps)
		}
	}
	if slug != "" {
		return filepath.Join(root, slug, t.ID), nil
	}
	return filepath.Join(root, t.ID), nil
}

func isScratchDir(dataDir, dir string) bool {
	if dataDir == "" || dir == "" {
		return false
	}
	rel, err := filepath.Rel(filepath.Join(dataDir, "scratch"), dir)
	return err == nil && rel != "." && filepath.IsLocal(rel)
}

func isManagedWorktreePath(dataDir, dir, id string) bool {
	if dir == "" {
		return false
	}
	if dataDir != "" {
		if rel, err := filepath.Rel(filepath.Join(dataDir, "worktrees"), dir); err == nil && rel != "." && filepath.IsLocal(rel) {
			return true
		}
	}
	return filepath.Base(dir) == id
}

// collectThreadTree returns the thread's descendants (subagents and side chats
// at any depth), ordered leaves-first so dependents are stopped and archived
// before their parent or host.
func (s *Threads) collectThreadTree(ctx context.Context, rootID string) ([]data.Thread, error) {
	seen := map[string]bool{rootID: true}
	var order []data.Thread
	var walk func(id string) error
	walk = func(id string) error {
		children, err := s.Store.ChildThreads(ctx, id, true)
		if err != nil {
			return err
		}
		assigned, err := s.Store.AssignedCrewThreads(ctx, id, true)
		if err != nil {
			return err
		}
		sides, err := s.Store.SideThreads(ctx, id, true)
		if err != nil {
			return err
		}
		deps := append(append(children, assigned...), sides...)
		for _, dep := range deps {
			if seen[dep.ID] {
				continue
			}
			seen[dep.ID] = true
			if err := walk(dep.ID); err != nil {
				return err
			}
			order = append(order, dep)
		}
		return nil
	}
	if err := walk(rootID); err != nil {
		return nil, err
	}
	return order, nil
}

// Delete permanently removes a thread and its entire dependency tree (subagents
// and side chats at any depth) from the database across all nodes, stopping any
// active turns and removing local worktrees before purging thread_runtime.
func (s *Threads) Delete(ctx context.Context, id string, keepWorktree bool) error {
	t, err := s.Store.ThreadIncludingArchived(ctx, id)
	if err != nil {
		return err
	}
	if t.SideOf != nil {
		keepWorktree = true
	}
	descendants, err := s.collectThreadTree(ctx, id)
	if err != nil {
		return err
	}
	ids := make([]string, 0, len(descendants)+1)
	for _, d := range descendants {
		if d.ArchivedAt == nil {
			// Local worktrees are removed synchronously below before PurgeThreads
			// deletes thread_runtime; remote nodes handle their own worktree.
			keep := keepWorktree || d.SideOf != nil || d.NodeID == s.Node
			_ = s.Archive(ctx, d.ID, ArchiveOptions{KeepWorktree: keep})
		}
		ids = append(ids, d.ID)
	}
	if t.ArchivedAt == nil {
		keep := keepWorktree || t.NodeID == s.Node
		if err := s.Archive(ctx, t.ID, ArchiveOptions{KeepWorktree: keep}); err != nil {
			return err
		}
	}
	if !keepWorktree {
		for _, target := range append(descendants, t) {
			if target.SideOf != nil || target.NodeID != s.Node {
				continue
			}
			s.Runtime.CloseThread(target.ID)
			s.Runtime.DropSnapshots(ctx, target.ID)
			if err := s.Runtime.Remove(ctx, target.ID, true); err != nil && !errors.Is(err, runtime.ErrNotFound) {
				log.Printf("threads: remove worktree on delete %s: %v", target.ID, err)
			}
		}
	}
	ids = append(ids, t.ID)
	return s.Store.PurgeThreads(ctx, ids)
}

// MoveProject assigns a project (and its workspace/worktree when the project
// has a repository or folder) to a standalone code thread that does not yet
// belong to any project or branch.
func (s *Threads) MoveProject(ctx context.Context, id, projectID string) (data.Thread, error) {
	projectID = strings.TrimSpace(projectID)
	if projectID == "" {
		return data.Thread{}, data.ErrInvalid.Msgf("project_id is required")
	}
	t, err := s.Store.Thread(ctx, id)
	if err != nil {
		return data.Thread{}, err
	}
	if t.NodeID != s.Node {
		return data.Thread{}, apperr.New(apperr.NodeOffline, "the thread must be moved on its owner node").With("thread", true)
	}
	if threadmode.Of(t.Mode) != threadmode.Code {
		return data.Thread{}, data.ErrInvalid.Msgf("a chat thread cannot be moved to a project")
	}
	if (t.ProjectID != nil && *t.ProjectID != "") || t.Branch != "" {
		return data.Thread{}, data.ErrInvalid.Msgf("the thread already belongs to a project or has a worktree")
	}
	if s.Runtime.Running(id) {
		return data.Thread{}, apperr.New(apperr.Busy, "wait for the running turn to finish before moving the thread")
	}
	repositoryID, repo, err := RepositoryCheckout(ctx, s.Store, &projectID, "")
	if err != nil {
		return data.Thread{}, err
	}
	defaults := s.Settings.ThreadSettings()
	t.ProjectID = &projectID
	in := CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{ProjectID: &projectID, RepositoryID: repositoryID, Title: t.Title}}
	var prepared preparedWorkspace
	if repositoryID == "" && repo != "" {
		prepared, err = s.prepareFolder(ctx, &t, in, repo, defaults)
	} else if repo != "" {
		prepared, err = s.prepareWorkspace(ctx, &t, in, repo, defaults)
	}
	if err != nil {
		return data.Thread{}, err
	}
	if prepared.dir != "" {
		if err := s.Runtime.RebindWorkspace(ctx, t.ID, t.Provider, prepared.dir, prepared.base); err != nil {
			return data.Thread{}, errors.Join(err, s.undoWorkspace(ctx, prepared))
		}
	}
	fields := data.Fields{"project_id": projectID}
	if t.Branch != "" {
		fields["branch"] = t.Branch
	}
	updated, err := s.Store.PatchThread(ctx, t.ID, fields)
	if err != nil {
		return data.Thread{}, errors.Join(err, s.undoWorkspace(ctx, prepared))
	}
	return updated, nil
}

// ContinueInProject creates a new thread in projectID inheriting the model and
// settings of id and linking it via OriginID, leaving the original thread and
// its worktree untouched.
func (s *Threads) ContinueInProject(ctx context.Context, id, projectID string) (data.Thread, error) {
	projectID = strings.TrimSpace(projectID)
	if projectID == "" {
		return data.Thread{}, data.ErrInvalid.Msgf("project_id is required")
	}
	src, err := s.Store.Thread(ctx, id)
	if err != nil {
		return data.Thread{}, err
	}
	in := CreateThread{
		Node: src.NodeID,
		CreateThreadRequest: peerapi.CreateThreadRequest{
			ProjectID: &projectID,
			OriginID:  &src.ID,
			Title:     src.Title,
			Mode:      string(threadmode.Code),
		},
	}
	in.Inherit = &src
	created, err := s.Create(ctx, in)
	if err == nil && src.SideOf != nil && src.NodeID == s.Node {
		err = s.Runtime.FixSideContext(ctx, src, created.ID)
	}
	return created, err
}
