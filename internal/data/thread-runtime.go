package data

import (
	"context"
	"slices"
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
// trash list, since archived threads are not in trashKinds). Applying the purge
// removes the local rows of each thread on every node; the threads derived from
// them are unlinked with replicated writes, which outlive the deletion marks.
func (s *Store) PurgeThreads(ctx context.Context, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	var targets []oplog.Target
	unlinks := map[string]map[string]any{}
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
		for _, link := range []struct{ column, sql string }{
			{"parent_id", `SELECT id FROM threads WHERE parent_id = ?1`},
			{"origin_id", `SELECT id FROM threads WHERE origin_id = ?1`},
		} {
			children, err := s.ids(ctx, link.sql, id)
			if err != nil {
				return err
			}
			for _, child := range children {
				if slices.Contains(ids, child) {
					continue
				}
				if unlinks[child] == nil {
					unlinks[child] = map[string]any{}
				}
				unlinks[child][link.column] = nil
			}
		}
	}
	linked := make([]string, 0, len(unlinks))
	for id := range unlinks {
		linked = append(linked, id)
	}
	slices.Sort(linked)
	return s.log.Tx(ctx, func(tx *oplog.Tx) error {
		for _, id := range linked {
			if _, err := tx.Write("thread", id, unlinks[id]); err != nil {
				return err
			}
		}
		return tx.Purge(oplog.PurgeManual, s.now().UTC().Format(time.RFC3339Nano), targets)
	})
}
