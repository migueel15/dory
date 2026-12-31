package app

import (
	"context"
	"log"
	"strings"
	"sync"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/workspace"
)

// ThreadPullChecker reports whether a thread already has a PR linked in its
// current cycle. Optional on ThreadStore implementations.
type ThreadPullChecker interface {
	HasCyclePull(ctx context.Context, threadID, cycleStartedAt string) (bool, error)
}

// TaskBranchSync updates a task's branch conditionally when a provisional
// thread branch is renamed. Optional on Tasks/Threads wiring.
type TaskBranchSync interface {
	RenameTaskBranch(ctx context.Context, taskID, oldBranch, newBranch string) error
}

// TaskContextReader loads task metadata (title, issue, description) so
// background naming preserves task context without blocking creation.
type TaskContextReader interface {
	TaskBranchContext(ctx context.Context, taskID string) (BranchContext, error)
}

type asyncNamingState struct {
	mu                sync.Mutex
	cancel            context.CancelFunc
	done              chan struct{}
	repo              string
	worktreeDir       string
	provisionalBranch string
	initialTitle      string
	expectedCycle     string
	taskID            string
	worktreeReady     bool
	createdBranch     bool
	targetBranch      string
	targetTitle       string
	applied           bool
	cancelled         bool
}

type asyncNamingRequest struct {
	threadID          string
	repo              string
	provisionalBranch string
	initialTitle      string
	text              string
	taskID            string
	wantTitle         bool
	wantBranch        bool
	defaults          ThreadSettings
}

// BranchRenamePending reports whether threadID still has an automatic
// provisional branch rename in flight.
func (s *Threads) BranchRenamePending(threadID string) bool {
	s.namingMu.Lock()
	st := s.pendingNaming[threadID]
	s.namingMu.Unlock()
	if st == nil {
		return false
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	return !st.applied && !st.cancelled && st.provisionalBranch != ""
}

func (s *Threads) cancelPendingNaming(threadID string) {
	s.namingMu.Lock()
	st := s.pendingNaming[threadID]
	delete(s.pendingNaming, threadID)
	s.namingMu.Unlock()
	if st == nil {
		return
	}
	st.mu.Lock()
	st.cancelled = true
	cancel := st.cancel
	st.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (s *Threads) startAsyncNaming(ctx context.Context, req asyncNamingRequest) *asyncNamingState {
	namingCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), threadTitleTimeout)
	st := &asyncNamingState{
		cancel:            cancel,
		done:              make(chan struct{}),
		repo:              req.repo,
		provisionalBranch: req.provisionalBranch,
		initialTitle:      req.initialTitle,
		taskID:            req.taskID,
	}
	s.namingMu.Lock()
	if s.pendingNaming == nil {
		s.pendingNaming = map[string]*asyncNamingState{}
	}
	if prev := s.pendingNaming[req.threadID]; prev != nil {
		prev.mu.Lock()
		prev.cancelled = true
		if prev.cancel != nil {
			prev.cancel()
		}
		prev.mu.Unlock()
	}
	s.pendingNaming[req.threadID] = st
	s.namingMu.Unlock()

	go s.runAsyncNaming(namingCtx, req, st)
	return st
}

func (s *Threads) runAsyncNaming(ctx context.Context, req asyncNamingRequest, st *asyncNamingState) {
	defer func() {
		st.cancel()
		close(st.done)
	}()

	info := BranchContext{
		Title: req.initialTitle,
		Text:  req.text,
	}
	if req.taskID != "" {
		if reader, ok := s.Tasks.(TaskContextReader); ok {
			if taskInfo, err := reader.TaskBranchContext(ctx, req.taskID); err == nil {
				if taskInfo.Title != "" {
					info.Title = taskInfo.Title
				}
				if taskInfo.IssueNumber > 0 {
					info.IssueNumber = taskInfo.IssueNumber
				}
				if taskInfo.Description != "" {
					info.Description = taskInfo.Description
				}
			}
		}
	}

	var generatedTitle, generatedBranch string
	usageLimited := false

	if req.wantBranch && req.wantTitle && canCombineTitleBranch(s.Namer, req.defaults) {
		if namer, ok := s.Namer.(ModelBranchNamer); ok {
			res := namer.CombinedDetailed(ctx, req.defaults.BranchMode, req.defaults.BranchNaming, info)
			if res.OK {
				generatedTitle, generatedBranch = res.Title, res.Branch
			} else if res.UsageLimit {
				usageLimited = true
			}
		}
	}

	if ctx.Err() != nil {
		st.mu.Lock()
		st.cancelled = true
		st.mu.Unlock()
		return
	}

	if !usageLimited {
		if req.wantBranch && generatedBranch == "" && s.Namer != nil {
			mode := strings.TrimSpace(req.defaults.BranchMode)
			if mode == "" {
				mode = BranchModeConventional
			}
			if mode != BranchModeSimple {
				generatedBranch = s.Namer.Name(ctx, mode, req.defaults.BranchNaming, info)
			}
		}
		if req.wantTitle && generatedTitle == "" && req.defaults.TitleModel.Provider != "" && ctx.Err() == nil {
			if runner, ok := s.Runtime.(oneShotRunner); ok {
				answer, err := runner.OneShot(ctx, req.defaults.TitleModel.Provider, req.defaults.TitleModel.Model, threadTitlePrompt(req.text))
				if err != nil {
					if !isUsageLimitErr(err) {
						log.Printf("threads: title of %s: %v", req.threadID, err)
					}
				} else if title, ok := validTitle(answer); ok {
					generatedTitle = title
				}
			}
		}
	}

	if generatedTitle != "" {
		s.applyAsyncTitle(ctx, req.threadID, req.initialTitle, generatedTitle)
	}

	st.mu.Lock()
	st.targetTitle = generatedTitle
	st.targetBranch = generatedBranch
	ready := st.worktreeReady
	created := st.createdBranch
	dir := st.worktreeDir
	cycle := st.expectedCycle
	cancelled := st.cancelled
	if generatedBranch == "" || generatedBranch == st.provisionalBranch {
		st.applied = true
	}
	st.mu.Unlock()

	if cancelled || generatedBranch == "" || generatedBranch == st.provisionalBranch {
		s.clearNamingEntry(req.threadID, st)
		return
	}

	if ready && created && dir != "" {
		s.safeRenameBranch(context.WithoutCancel(ctx), req.threadID, st, dir, cycle, generatedBranch)
		s.clearNamingEntry(req.threadID, st)
	}
}

func (s *Threads) clearNamingEntry(threadID string, st *asyncNamingState) {
	s.namingMu.Lock()
	if s.pendingNaming[threadID] == st {
		delete(s.pendingNaming, threadID)
	}
	s.namingMu.Unlock()
}

func (s *Threads) waitPendingNaming(threadID string) {
	s.namingMu.Lock()
	st := s.pendingNaming[threadID]
	s.namingMu.Unlock()
	if st != nil {
		<-st.done
	}
}

func (s *Threads) applyAsyncTitle(ctx context.Context, threadID, initialTitle, newTitle string) {
	if newTitle == "" || newTitle == initialTitle {
		return
	}
	current, err := s.Store.Thread(ctx, threadID)
	if err != nil || current.ArchivedAt != nil || (current.NodeID != "" && current.NodeID != s.Node) {
		return
	}
	if current.Title != initialTitle {
		return
	}
	if _, err := s.Store.PatchThread(ctx, threadID, data.Fields{"title": newTitle}); err != nil {
		log.Printf("threads: save title of %s: %v", threadID, err)
	}
}

// consumeReadyBranch returns the model-generated branch if naming already
// finished before git worktree add, avoiding any later rename.
func (st *asyncNamingState) consumeReadyBranch(ctx context.Context, exists func(context.Context, string) bool) (string, bool) {
	if st == nil {
		return "", false
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	if st.cancelled || st.applied || st.targetBranch == "" {
		return "", false
	}
	branch := st.targetBranch
	if exists != nil {
		branch = uniqueBranch(ctx, exists, branch)
	}
	st.applied = true
	return branch, true
}

func derefStr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// markWorktreeReady notifies the async naming state that the worktree is ready.
// If the model already produced a branch while Git was busy, it triggers the
// safe rename immediately in the background.
func (s *Threads) markWorktreeReady(ctx context.Context, threadID string, st *asyncNamingState, worktreeDir string, createdBranch bool) {
	if st == nil {
		return
	}
	var expectedCycle string
	if cur, err := s.Store.Thread(ctx, threadID); err == nil {
		expectedCycle = derefStr(cur.CycleStartedAt)
	}
	st.mu.Lock()
	st.worktreeDir = worktreeDir
	st.createdBranch = createdBranch
	st.expectedCycle = expectedCycle
	st.worktreeReady = true
	target := st.targetBranch
	applied := st.applied
	cancelled := st.cancelled
	st.mu.Unlock()

	if cancelled || applied || !createdBranch {
		s.clearNamingEntry(threadID, st)
		return
	}
	if target != "" && target != st.provisionalBranch {
		go func() {
			s.safeRenameBranch(context.WithoutCancel(ctx), threadID, st, worktreeDir, expectedCycle, target)
			s.clearNamingEntry(threadID, st)
		}()
	}
}

// safeRenameBranch renames a provisional branch created by this preparation
// while the agent may already be working, without calling RebindWorkspace.
func (s *Threads) safeRenameBranch(ctx context.Context, threadID string, st *asyncNamingState, worktreeDir, expectedCycle, desired string) {
	st.mu.Lock()
	if st.applied || st.cancelled {
		st.mu.Unlock()
		return
	}
	provisional := st.provisionalBranch
	repo := st.repo
	taskID := st.taskID
	st.mu.Unlock()

	if provisional == "" || desired == "" || desired == provisional || worktreeDir == "" {
		return
	}

	// Remote publication check runs outside the thread lock so network latency
	// never stalls lifecycle operations.
	if published, checked := workspace.RemoteHeadExists(ctx, worktreeDir, provisional); !checked || published {
		return
	}

	unlock := s.lockThread(threadID)
	defer unlock()

	st.mu.Lock()
	if st.applied || st.cancelled {
		st.mu.Unlock()
		return
	}
	st.applied = true
	st.mu.Unlock()

	current, err := s.Store.Thread(ctx, threadID)
	if err != nil || current.ArchivedAt != nil || (current.NodeID != "" && current.NodeID != s.Node) {
		return
	}
	if expectedCycle != "" && derefStr(current.CycleStartedAt) != expectedCycle {
		return
	}
	if current.Branch != provisional {
		return
	}
	if checker, ok := s.Store.(ThreadPullChecker); ok {
		if hasPR, err := checker.HasCyclePull(ctx, threadID, derefStr(current.CycleStartedAt)); err != nil || hasPR {
			return
		}
	}
	if s.Runtime != nil {
		if wts, err := s.Runtime.Worktrees(ctx); err == nil {
			for _, wt := range wts {
				if wt.Path == worktreeDir && len(wt.Threads) > 1 {
					return
				}
			}
		}
	}

	// Re-verify local Git state right before renaming.
	head, err := workspace.CurrentBranch(ctx, worktreeDir)
	if err != nil || head != provisional {
		return
	}
	if workspace.GitOpInProgress(ctx, worktreeDir) {
		return
	}
	if workspace.HasUpstream(ctx, worktreeDir, provisional) {
		return
	}

	target := uniqueBranch(ctx, func(c context.Context, name string) bool {
		return s.Workspace.BranchExists(c, repo, name)
	}, desired)
	if target == "" || target == provisional {
		return
	}

	if err := workspace.RenameBranch(ctx, worktreeDir, provisional, target); err != nil {
		log.Printf("threads: rename provisional branch %s (%s -> %s): %v", threadID, provisional, target, err)
		return
	}

	// Verify HEAD after rename and reconcile from Git on partial failure.
	afterHead, err := workspace.CurrentBranch(ctx, worktreeDir)
	if err != nil || afterHead == "" {
		return
	}
	if _, err := s.Store.PatchThread(ctx, threadID, data.Fields{"branch": afterHead}); err != nil {
		log.Printf("threads: persist renamed branch %s (%s): %v", threadID, afterHead, err)
		return
	}
	if taskID != "" {
		if syncer, ok := s.Tasks.(TaskBranchSync); ok {
			if err := syncer.RenameTaskBranch(ctx, taskID, provisional, afterHead); err != nil {
				log.Printf("threads: sync task branch %s (%s -> %s): %v", taskID, provisional, afterHead, err)
			}
		}
	}
}
