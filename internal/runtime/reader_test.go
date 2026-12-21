package runtime

import (
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/localdb"
)

func TestManagerWithReader(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "dory.db")
	db, err := localdb.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	reader, err := localdb.OpenReader(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()

	m := &Manager{db: db, reader: reader}

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `INSERT INTO thread_events(thread_id, seq, run_id, type, item_id, payload, created_at) VALUES ('t1', 1, 'r1', 'message', 'm1', '{}', '2026-01-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}

	if seq := m.EventSeq(ctx, "t1"); seq != 0 {
		t.Fatalf("EventSeq during write tx = %d, want 0", seq)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if seq := m.EventSeq(ctx, "t1"); seq != 1 {
		t.Fatalf("EventSeq after commit = %d, want 1", seq)
	}
	events, err := m.EventsAfter(ctx, "t1", 0, 10)
	if err != nil || len(events) != 1 {
		t.Fatalf("EventsAfter = (%d, %v), want (1, nil)", len(events), err)
	}
	if _, err := m.Messages(ctx, "t1"); err != nil {
		t.Fatalf("Messages with reader: %v", err)
	}
}
