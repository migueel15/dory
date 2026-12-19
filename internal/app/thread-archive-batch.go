package app

import (
	"context"
	"slices"
	"sync"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
)

// Reasons why a batch leaves a thread as it is.
const (
	ArchiveSkipArchived = "already_archived"
	ArchiveSkipActive   = "active"
)

// ArchiveSkip is a thread a batch did not touch.
type ArchiveSkip struct {
	ThreadID string `json:"thread_id"`
	Title    string `json:"title"`
	Reason   string `json:"reason"`
	// ActiveIDs are the running turns of the thread or its subagents.
	ActiveIDs []string `json:"active_ids,omitempty"`
}

// ArchiveBatchResult says what happened to each thread of a batch. Archived
// and Failed also name the subagents that went with the requested threads.
type ArchiveBatchResult struct {
	Archived []string         `json:"archived"`
	Skipped  []ArchiveSkip    `json:"skipped"`
	Failed   []ArchiveFailure `json:"failed"`
}

// ArchiveBatch archives several threads with their subagents, keeping their
// worktrees. It never stops a running turn, and a failure does not abort the
// rest. Nodes go in parallel; once one is unreachable its remaining threads
// fail at once instead of waiting for a timeout each.
func (s *Threads) ArchiveBatch(ctx context.Context, ids []string) ArchiveBatchResult {
	res := ArchiveBatchResult{Archived: []string{}, Skipped: []ArchiveSkip{}, Failed: []ArchiveFailure{}}
	listed := map[string]data.Thread{}
	var order []data.Thread
	seen := map[string]bool{}
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		t, err := s.Store.ThreadIncludingArchived(ctx, id)
		if err != nil {
			res.Failed = append(res.Failed, ArchiveFailure{ThreadID: id, Error: err.Error()})
			continue
		}
		listed[id] = t
		order = append(order, t)
	}

	// A subagent listed next to its parent goes in the parent's queue and after
	// it, so the two never archive the same thread at once.
	depth := map[string]int{}
	queues := map[string][]data.Thread{}
	for _, t := range order {
		root := t
		for root.ParentID != nil && depth[t.ID] < len(order) {
			parent, ok := listed[*root.ParentID]
			if !ok {
				break
			}
			root = parent
			depth[t.ID]++
		}
		queues[root.NodeID] = append(queues[root.NodeID], t)
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	for _, queue := range queues {
		slices.SortStableFunc(queue, func(a, b data.Thread) int { return depth[a.ID] - depth[b.ID] })
		wg.Go(func() {
			part := s.archiveQueue(ctx, queue)
			mu.Lock()
			defer mu.Unlock()
			res.Archived = append(res.Archived, part.Archived...)
			res.Skipped = append(res.Skipped, part.Skipped...)
			res.Failed = append(res.Failed, part.Failed...)
		})
	}
	wg.Wait()
	return res
}

// archiveQueue archives threads one after another.
func (s *Threads) archiveQueue(ctx context.Context, queue []data.Thread) ArchiveBatchResult {
	var res ArchiveBatchResult
	done := map[string]bool{}   // archived or failed as part of an earlier group
	down := map[string]string{} // unreachable node -> its error
	fail := func(f ArchiveFailure) {
		done[f.ThreadID] = true
		res.Failed = append(res.Failed, f)
	}
	for _, t := range queue {
		if done[t.ID] {
			continue
		}
		if reason, ok := down[t.NodeID]; ok && t.ArchivedAt == nil {
			fail(ArchiveFailure{ThreadID: t.ID, Title: t.Title, Error: reason})
			continue
		}
		group, err := s.ArchiveGroup(ctx, ArchiveGroupRequest{ThreadID: t.ID, Scope: ArchiveScopeThread, KeepWorktree: true})
		if err != nil {
			fail(ArchiveFailure{ThreadID: t.ID, Title: t.Title, Error: err.Error()})
			continue
		}
		if group.NeedsConfirmation {
			res.Skipped = append(res.Skipped, ArchiveSkip{ThreadID: t.ID, Title: t.Title, Reason: ArchiveSkipActive, ActiveIDs: group.ActiveIDs})
			continue
		}
		for _, id := range group.Archived {
			done[id] = true
			res.Archived = append(res.Archived, id)
		}
		for _, f := range group.Failed {
			if e := apperr.As(f.err); e != nil && (e.Code == apperr.Unreachable || e.Code == apperr.NodeOffline) {
				down[f.node] = f.Error
			}
			fail(f)
		}
		if slices.Contains(group.Pending, t.ID) {
			fail(ArchiveFailure{ThreadID: t.ID, Title: t.Title, Error: "not archived because one of its subagents failed"})
		}
		if slices.Contains(group.Skipped, t.ID) {
			res.Skipped = append(res.Skipped, ArchiveSkip{ThreadID: t.ID, Title: t.Title, Reason: ArchiveSkipArchived})
		}
	}
	return res
}
