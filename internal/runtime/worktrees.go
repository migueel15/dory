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
	index := map[string]int{}
	out := []ThreadWorktree{}
	for _, t := range threads {
		dir, err := m.worktreeDir(ctx, t.ID)
		if err != nil || dir == "" {
			continue
		}
		if info, err := os.Stat(dir); err != nil || !info.IsDir() {
			continue
		}
		i, ok := index[dir]
		if !ok {
			i = len(out)
			index[dir] = i
			out = append(out, ThreadWorktree{Path: dir})
		}
		out[i].Threads = append(out[i].Threads, t)
	}
	return out, nil
}
