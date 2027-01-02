package data

import (
	"context"
	"encoding/json"
	"time"

	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/schema"
)

// CreateLocalThread inserts the replicated thread and registers its local
// runtime atomically. The oplog publishes the thread after both writes commit.
func (s *Store) CreateLocalThread(ctx context.Context, t Thread, register func(*oplog.Tx, Thread) error) (Thread, error) {
	return s.Threads().save(ctx, t, false, register)
}

func (s *Store) Thread(ctx context.Context, id string) (Thread, error) {
	return s.Threads().Get(ctx, id)
}

// PurgedGroupMembers only returns confirmed deletions. A thread absent from
// this node may still be on its way from another node.
func (s *Store) PurgedGroupMembers(ctx context.Context, groupsJSON string) ([]string, error) {
	return s.ids(ctx, `SELECT DISTINCT member.value
		FROM json_each(?) AS g, json_each(g.value, '$.thread_ids') AS member
		WHERE EXISTS (SELECT 1 FROM purges WHERE entity = 'thread' AND target_id = member.value)
		AND NOT EXISTS (SELECT 1 FROM threads WHERE id = member.value)`, groupsJSON)
}

// Purged returns which of ids were permanently deleted. An id this node does not
// know may still be on its way from another node, so it is left out.
func (s *Store) Purged(ctx context.Context, entity string, ids []string) ([]string, error) {
	spec, ok := schema.Lookup(entity)
	if !ok {
		return nil, ErrInvalid.Msgf("unknown entity %q", entity)
	}
	if len(ids) == 0 {
		return nil, nil
	}
	arg, err := json.Marshal(map[string]any{"entity": entity, "ids": ids})
	if err != nil {
		return nil, err
	}
	return s.ids(ctx, `SELECT value FROM json_each(?1, '$.ids')
		WHERE EXISTS (SELECT 1 FROM purges WHERE entity = json_extract(?1, '$.entity') AND target_id = value)
		AND NOT EXISTS (SELECT 1 FROM `+spec.Table+` WHERE id = value)`, string(arg))
}

// FolderInUse says whether a thread of this node works in dir or inside it.
func (s *Store) FolderInUse(ctx context.Context, dir string) (bool, error) {
	users, err := s.ids(ctx, `SELECT thread_id FROM thread_runtime
		WHERE ?1 IN (worktree_path, workspace_root)
		OR substr(worktree_path, 1, length(?1) + 1) = ?1 || '/'
		OR substr(workspace_root, 1, length(?1) + 1) = ?1 || '/' LIMIT 1`, dir)
	return len(users) > 0, err
}

// ThreadIncludingArchived reads a thread even after it was archived, so its
// subagents can still be archived later.
func (s *Store) ThreadIncludingArchived(ctx context.Context, id string) (Thread, error) {
	found, err := s.Threads().List(ctx, Filter{Fields: map[string]any{"id": id}, IncludeArchived: true, Limit: 1})
	if err != nil {
		return Thread{}, err
	}
	if len(found) == 0 {
		return Thread{}, ErrNotFound
	}
	return found[0], nil
}

// ChildThreads lists the threads a thread spawned. Archived children come too
// when asked, so archiving a group can skip the ones already done.
func (s *Store) ChildThreads(ctx context.Context, parent string, includeArchived bool) ([]Thread, error) {
	return s.Threads().ListAll(ctx, Filter{Fields: map[string]any{"parent_id": parent}, IncludeArchived: includeArchived})
}

// SideThreads lists the side chats of a thread.
func (s *Store) SideThreads(ctx context.Context, host string, includeArchived bool) ([]Thread, error) {
	return s.Threads().ListAll(ctx, Filter{Fields: map[string]any{"side_of": host}, IncludeArchived: includeArchived})
}

// AssignedCrewThreads lists the threads assigned to a captain via captain_id.
func (s *Store) AssignedCrewThreads(ctx context.Context, captain string, includeArchived bool) ([]Thread, error) {
	return s.Threads().ListAll(ctx, Filter{Fields: map[string]any{"captain_id": captain}, IncludeArchived: includeArchived})
}

// CrewThreads returns the deduplicated union of AssignedCrewThreads and
// ChildThreads, preserving order.
func (s *Store) CrewThreads(ctx context.Context, captain string, includeArchived bool) ([]Thread, error) {
	assigned, err := s.AssignedCrewThreads(ctx, captain, includeArchived)
	if err != nil {
		return nil, err
	}
	children, err := s.ChildThreads(ctx, captain, includeArchived)
	if err != nil {
		return nil, err
	}
	seen := make(map[string]struct{}, len(assigned)+len(children))
	crew := make([]Thread, 0, len(assigned)+len(children))
	for _, t := range assigned {
		if _, ok := seen[t.ID]; ok {
			continue
		}
		seen[t.ID] = struct{}{}
		crew = append(crew, t)
	}
	for _, t := range children {
		if _, ok := seen[t.ID]; ok {
			continue
		}
		seen[t.ID] = struct{}{}
		crew = append(crew, t)
	}
	return crew, nil
}

// ArchiveThread hides a thread once. Archiving it again keeps the date of the
// archival already done, so a retry changes nothing and no replica is told
// about a second archival.
func (s *Store) ArchiveThread(ctx context.Context, id string) error {
	threads := s.Threads()
	spec, _ := schema.Lookup("thread")
	return s.log.Tx(ctx, func(tx *oplog.Tx) error {
		t, err := threads.get(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if t.ArchivedAt != nil {
			return nil
		}
		_, err = threads.patchTx(ctx, tx, spec, id, nil, Fields{"archived_at": s.now().UTC().Format(time.RFC3339Nano)})
		return err
	})
}

// PatchThread applies a replicated patch to a thread row.
func (s *Store) PatchThread(ctx context.Context, id string, fields Fields) (Thread, error) {
	return s.Threads().Patch(ctx, id, fields)
}

// PurgeThreads permanently deletes threads across all nodes (bypassing the
// trash list, since archived threads are not in trashKinds). Local runtime,
// message, and dependent rows are cleaned up inside the oplog purge transaction
// on every node that applies the mark.
func (s *Store) PurgeThreads(ctx context.Context, ids []string) error {
	return s.purgeThreads(ctx, oplog.PurgeManual, ids)
}

// taskThreads takes the id of a task and names its threads "tree": archived or
// not, with their subagents and side chats. One that belongs to another task is
// left out.
const taskThreads = `WITH RECURSIVE tree(id) AS (
		SELECT id FROM threads WHERE task_id = ?1
		UNION
		SELECT t.id FROM threads t JOIN tree ON t.parent_id = tree.id OR t.side_of = tree.id
		WHERE COALESCE(t.task_id, '') IN ('', ?1)
	) `

// taskInUse says whether a thread of the task is not archived, or was used or
// archived after since. Subagents and side chats only count by their use.
func (s *Store) taskInUse(ctx context.Context, task string, since time.Time) (bool, error) {
	times, err := s.ids(ctx, taskThreads+`
		SELECT CASE WHEN archived_at IS NOT NULL THEN archived_at
			WHEN parent_id IS NULL AND side_of IS NULL THEN 'active' ELSE '' END
		FROM threads WHERE id IN (SELECT id FROM tree)
		UNION ALL
		SELECT COALESCE(last_activity_at, '') FROM thread_state WHERE thread_id IN (SELECT id FROM tree)`, task)
	if err != nil {
		return false, err
	}
	for _, value := range times {
		if value == "active" {
			return true, nil
		}
		if at, err := time.Parse(time.RFC3339Nano, value); err == nil && !at.Before(since) {
			return true, nil
		}
	}
	return false, nil
}

// purgeTaskThreads deletes the threads of a task, archived or not, with their
// subagents and side chats. One that belongs to another task stays.
func (s *Store) purgeTaskThreads(ctx context.Context, task string) error {
	ids, err := s.ids(ctx, taskThreads+`SELECT id FROM tree`, task)
	if err != nil {
		return err
	}
	return s.purgeThreads(ctx, oplog.PurgeTask, ids)
}

// ThreadsPurgedWithTask lists the threads deleted because their task was.
func (s *Store) ThreadsPurgedWithTask(ctx context.Context) ([]string, error) {
	return s.ids(ctx, `SELECT target_id FROM purges WHERE entity = 'thread' AND reason = ?1
		AND NOT EXISTS (SELECT 1 FROM threads WHERE id = target_id)`, oplog.PurgeTask)
}

func (s *Store) purgeThreads(ctx context.Context, reason string, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	var targets []oplog.Target
	for _, id := range ids {
		for _, q := range []struct{ entity, sql string }{
			{"thread_pull", `SELECT thread_id || '/' || repository_id || '/' || number FROM thread_pulls WHERE thread_id = ?1`},
			{"artifact_link", `SELECT artifact_id || '/' || thread_id FROM artifact_links WHERE thread_id = ?1`},
		} {
			depIDs, err := s.ids(ctx, q.sql, id)
			if err != nil {
				return err
			}
			for _, depID := range depIDs {
				targets = append(targets, oplog.Target{Entity: q.entity, ID: depID})
			}
		}
		targets = append(targets, oplog.Target{Entity: "thread", ID: id})
	}
	return s.log.Purge(ctx, reason, s.now().UTC().Format(time.RFC3339Nano), targets)
}
