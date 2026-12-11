package runtime

import (
	"context"
	"os"

	"github.com/migueel15/dory/internal/data"
)

// ThreadWorktree is a worktree Dory made on this node and its threads,
// archived ones included.
type ThreadWorktree struct {
	Path    string
	Threads []data.Thread
}

// Worktrees lists the worktrees of the threads of this node that still exist.
func (m *Manager) Worktrees(ctx context.Context) ([]ThreadWorktree, error) {
	threads, err := m.store.Threads().ListAll(ctx, data.Filter{Fields: map[string]any{"node_id": m.node}, IncludeArchived: true})
	if err != nil {
		return nil, err
	}
	// Group by checkout root first: a second thread can use a subdirectory
	// of a custom worktree named after the first thread.
	index := map[string]int{}
	managed := map[string]bool{}
	out := []ThreadWorktree{}
	for _, t := range threads {
		dir, err := m.workspaceRoot(ctx, t.ID)
		if err != nil || dir == "" {
			continue
		}
		if info, err := os.Stat(dir); err != nil || !info.IsDir() {
			continue
		}
		if m.managedWorktree(dir, t.ID) {
			managed[dir] = true
		}
		i, ok := index[dir]
		if !ok {
			i = len(out)
			index[dir] = i
			out = append(out, ThreadWorktree{Path: dir})
		}
		out[i].Threads = append(out[i].Threads, t)
	}
	kept := out[:0]
	for _, w := range out {
		if managed[w.Path] {
			kept = append(kept, w)
		}
	}
	return kept, nil
}
