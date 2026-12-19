package app

import (
	"context"
	"errors"
	"log"
	"time"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/runtime"
	"github.com/migueel15/dory/internal/workspace"
)

const maintenanceEvery = 2 * time.Minute

// StartWorktreeMaintenance pulls branches and removes worktrees of merged
// work according to the node settings.
func (a *Tasks) StartWorktreeMaintenance(ctx context.Context) {
	go func() {
		t := time.NewTicker(maintenanceEvery)
		defer t.Stop()
		for {
			a.AutoPull(ctx)
			a.RemoveMergedWorktrees(ctx)
			a.Finish(ctx)
			select {
			case <-ctx.Done():
				return
			case <-t.C:
			}
		}
	}()
}

// AutoPull fast-forwards the branch of every active thread of this node that
// runs in a checkout without uncommitted changes, when the node is set to.
func (a *Tasks) AutoPull(ctx context.Context) {
	th := a.Threads
	if !th.Settings.ThreadSettings().AutoPull {
		return
	}
	threads, err := a.Store.Threads().ListAll(ctx, data.Filter{Fields: map[string]any{"node_id": a.Node}})
	if err != nil {
		return
	}
	seen := map[string]bool{}
	for _, t := range threads {
		if t.Branch == "" || th.Runtime.Running(t.ID) {
			continue
		}
		if dir, err := th.Runtime.Dir(ctx, t.ID); err == nil && dir != "" && !seen[dir] {
			seen[dir] = true
			if err := th.Workspace.Pull(ctx, dir, t.Branch); err != nil && !errors.Is(err, workspace.ErrDirtyWorktree) {
				log.Printf("app: auto-pull %s: %v", t.Branch, err)
			}
		}
	}
}

// RemoveMergedWorktrees checks the individual cycle, even for standalone threads.
func (a *Tasks) RemoveMergedWorktrees(ctx context.Context) {
	if !a.Threads.Settings.ThreadSettings().RemoveWorktreeOnMerge {
		return
	}
	err := a.visitFinished(ctx, true, func(t data.Thread) error {
		err := a.Threads.Runtime.Remove(ctx, t.ID, false)
		if errors.Is(err, workspace.ErrDirtyWorktree) || errors.Is(err, runtime.ErrNotFound) {
			return nil
		}
		return err
	})
	if err != nil {
		log.Printf("worktree maintenance: %v", err)
	}
}
