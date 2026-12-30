package data

import (
	"context"
	"slices"
	"time"

	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/schema"
)

// RecentNotices returns all unread non-archived notices plus up to limit of the
// most recent non-archived notices, newest first.
func (s *Store) RecentNotices(ctx context.Context, limit int) ([]Notice, error) {
	if limit <= 0 {
		limit = 200
	}
	rows, err := s.readDB().QueryContext(ctx, `
		SELECT id, kind, title, body, url, presented_at, read_at, created_at, updated_at, archived_at
		FROM notices
		WHERE archived_at IS NULL
		  AND (read_at IS NULL OR id IN (
		    SELECT id FROM notices WHERE archived_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?
		  ))
		ORDER BY created_at DESC, id DESC`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Notice{}
	for rows.Next() {
		var n Notice
		if err := rows.Scan(&n.ID, &n.Kind, &n.Title, &n.Body, &n.URL, &n.PresentedAt, &n.ReadAt, &n.CreatedAt, &n.UpdatedAt, &n.ArchivedAt); err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

// MarkNoticesRead marks the given unread, non-archived notices (or all of them
// when ids is empty) as read in a single replicated transaction.
func (s *Store) MarkNoticesRead(ctx context.Context, ids []string) error {
	return s.log.Tx(ctx, func(tx *oplog.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id FROM notices WHERE archived_at IS NULL AND read_at IS NULL`)
		if err != nil {
			return err
		}
		defer rows.Close()
		var targets []string
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			if len(ids) == 0 || slices.Contains(ids, id) {
				targets = append(targets, id)
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if len(targets) == 0 {
			return nil
		}
		spec, _ := schema.Lookup("notice")
		fields := Fields{"read_at": s.now().UTC().Format(time.RFC3339Nano)}
		for _, id := range targets {
			if _, err := s.Notices().patchTx(ctx, tx, spec, id, nil, fields); err != nil {
				return err
			}
		}
		return nil
	})
}

// ArchiveNotices archives the given non-archived notices (or all of them when
// ids is empty) in a single replicated transaction, marking unread ones read.
func (s *Store) ArchiveNotices(ctx context.Context, ids []string) error {
	return s.log.Tx(ctx, func(tx *oplog.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id, read_at IS NULL FROM notices WHERE archived_at IS NULL`)
		if err != nil {
			return err
		}
		defer rows.Close()
		type target struct {
			id     string
			unread bool
		}
		var targets []target
		for rows.Next() {
			var t target
			if err := rows.Scan(&t.id, &t.unread); err != nil {
				return err
			}
			if len(ids) == 0 || slices.Contains(ids, t.id) {
				targets = append(targets, t)
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if len(targets) == 0 {
			return nil
		}
		spec, _ := schema.Lookup("notice")
		now := s.now().UTC().Format(time.RFC3339Nano)
		for _, t := range targets {
			fields := Fields{"archived_at": now}
			if t.unread {
				fields["read_at"] = now
			}
			if _, err := s.Notices().patchTx(ctx, tx, spec, t.id, nil, fields); err != nil {
				return err
			}
		}
		return nil
	})
}

// ArchiveReadNotices applies retention through the replicated log.
func (s *Store) ArchiveReadNotices(ctx context.Context, cutoff time.Time) error {
	return s.log.Tx(ctx, func(tx *oplog.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id FROM notices WHERE archived_at IS NULL AND read_at < ?`, cutoff.UTC().Format(time.RFC3339Nano))
		if err != nil {
			return err
		}
		defer rows.Close()
		var ids []string
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			ids = append(ids, id)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		spec, _ := schema.Lookup("notice")
		fields := Fields{"archived_at": s.now().UTC().Format(time.RFC3339Nano)}
		for _, id := range ids {
			if _, err := s.Notices().patchTx(ctx, tx, spec, id, nil, fields); err != nil {
				return err
			}
		}
		return nil
	})
}
