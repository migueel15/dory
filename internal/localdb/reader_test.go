package localdb

import (
	"path/filepath"
	"testing"
)

func TestOpenReader(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "dory.db")
	db, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	// synchronous must stay FULL (2) so mesh op numbers survive power loss.
	var syncMode int
	if err := db.QueryRowContext(ctx, `PRAGMA synchronous`).Scan(&syncMode); err != nil {
		t.Fatal(err)
	}
	if syncMode != 2 {
		t.Fatalf("PRAGMA synchronous = %d, want 2 (FULL)", syncMode)
	}

	reader, err := OpenReader(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()

	// Reader must reject writes.
	if _, err := reader.ExecContext(ctx, `INSERT INTO projects(id, name, slug, created_at, updated_at) VALUES ('p0', 'bad', 'bad', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`); err == nil {
		t.Fatal("expected reader to reject write")
	}

	// Start a write transaction on the main connection and leave it open.
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `INSERT INTO projects(id, name, slug, created_at, updated_at) VALUES ('p1', 'alpha', 'alpha', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}

	// Read through reader while write tx is open: must complete and see previous state.
	var count int
	if err := reader.QueryRowContext(ctx, `SELECT COUNT(*) FROM projects`).Scan(&count); err != nil {
		t.Fatalf("reader query during write tx failed: %v", err)
	}
	if count != 0 {
		t.Fatalf("count during uncommitted write tx = %d, want 0", count)
	}

	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	// After commit, the next read through reader must see the new row.
	if err := reader.QueryRowContext(ctx, `SELECT COUNT(*) FROM projects`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("count after commit = %d, want 1", count)
	}

	// VACUUM and wal_checkpoint(TRUNCATE) must still work with an idle reader open.
	if _, err := db.ExecContext(ctx, `VACUUM`); err != nil {
		t.Fatalf("VACUUM with idle reader failed: %v", err)
	}
	if _, err := db.ExecContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
		t.Fatalf("wal_checkpoint with idle reader failed: %v", err)
	}
}
