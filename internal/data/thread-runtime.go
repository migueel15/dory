package data

import (
	"context"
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
