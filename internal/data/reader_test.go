package data

import (
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func TestStoreWithReader(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "dory.db")
	db, err := localdb.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := New(db, log)

	// Without a reader, ListAll still works.
	if _, err := store.Projects().ListAll(ctx, Filter{}); err != nil {
		t.Fatalf("ListAll without reader: %v", err)
	}

	reader, err := localdb.OpenReader(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	store.SetReader(reader)

	// Uncommitted write on main connection must not block or leak into reader.
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `INSERT INTO projects(id, name, slug, created_at, updated_at) VALUES ('p1', 'alpha', 'alpha', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	got, err := store.Projects().ListAll(ctx, Filter{})
	if err != nil {
		t.Fatalf("ListAll during write tx: %v", err)
	}
	if len(got) != 0 {
		t.Fatalf("ListAll during write tx = %d rows, want 0", len(got))
	}

	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	got, err = store.Projects().ListAll(ctx, Filter{})
	if err != nil {
		t.Fatalf("ListAll after commit: %v", err)
	}
	if len(got) != 1 || got[0].ID != "p1" {
		t.Fatalf("ListAll after commit = %+v, want [p1]", got)
	}

	page, next, err := store.Projects().ListPage(ctx, Filter{Limit: 10})
	if err != nil || len(page) != 1 || next != 0 {
		t.Fatalf("ListPage = (%d, %d, %v), want (1, 0, nil)", len(page), next, err)
	}

	if _, err := store.BoardDependencies(ctx); err != nil {
		t.Fatalf("BoardDependencies with reader: %v", err)
	}
}
