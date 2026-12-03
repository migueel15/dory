package oplog

import (
	"database/sql"
	"testing"
	"time"
)

const stamp0 = "2026-01-01T00:00:00Z"

func pair(t *testing.T, db *sql.DB, peer *Log) {
	t.Helper()
	if _, err := db.Exec(`INSERT INTO peers(node_id, name, public_key, paired_at, info) VALUES (?, 'par', ?, '', '{"purges":true}')`, peer.Node(), peer.Node()); err != nil {
		t.Fatal(err)
	}
}

func count(t *testing.T, db *sql.DB, query string) (n int) {
	t.Helper()
	if err := db.QueryRow(query).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func newTask(t *testing.T, l *Log) {
	t.Helper()
	write(t, l, "task", "t1", map[string]any{"title": "secreto", "created_at": stamp0, "updated_at": stamp0})
	write(t, l, "plan", "pl1", map[string]any{"task_id": "t1", "version": 1, "revision": 1, "sections": map[string]any{}, "open_questions": []any{}, "author": "agent", "body_md": "secreto", "created_at": stamp0, "updated_at": stamp0})
}

func purge(t *testing.T, l *Log) {
	t.Helper()
	if err := l.Purge(t.Context(), PurgeManual, stamp0, []Target{{"task", "t1"}, {"plan", "pl1"}}); err != nil {
		t.Fatal(err)
	}
}

func assertGone(t *testing.T, db *sql.DB) {
	t.Helper()
	for _, q := range []string{
		`SELECT COUNT(*) FROM tasks`, `SELECT COUNT(*) FROM plans`,
		`SELECT COUNT(*) FROM ops WHERE fields LIKE '%secreto%'`,
		`SELECT COUNT(*) FROM row_snapshots WHERE columns LIKE '%secreto%'`,
		`SELECT COUNT(*) FROM tasks_fts WHERE tasks_fts MATCH 'secreto'`,
	} {
		if n := count(t, db, q); n != 0 {
			t.Fatalf("%s = %d", q, n)
		}
	}
}

func TestPurgeReachesAnOfflinePeerAndDoesNotResurrect(t *testing.T) {
	db, l := node(t)
	peerDB, peer := node(t)
	newTask(t, l)
	sync(t, l, peer)
	write(t, peer, "task", "t1", map[string]any{"description": "secreto sin enviar"})
	purge(t, l)
	assertGone(t, db)
	sync(t, l, peer)
	assertGone(t, peerDB)
	sync(t, peer, l)
	assertGone(t, db)
}

func TestPurgeOfAnUnknownRowIgnoresLateOperations(t *testing.T) {
	_, origin := node(t)
	db, l := node(t)
	newTask(t, origin)
	late, err := origin.Since(t.Context(), Vector{}, BatchSize)
	if err != nil {
		t.Fatal(err)
	}
	// The mark is written with a later clock by a node that never had the rows.
	l.clock.Observe(origin.clock.Now())
	purge(t, l)
	if err := l.Apply(t.Context(), late); err != nil {
		t.Fatal(err)
	}
	assertGone(t, db)
}

func TestMarksAreDroppedOnceConfirmedAndAbsentPeersDoNotResurrect(t *testing.T) {
	ctx := t.Context()
	db, l := node(t)
	awayDB, away := node(t)
	pair(t, db, away)
	newTask(t, l)
	sync(t, l, away)
	purge(t, l)
	if err := l.Compact(ctx); err != nil {
		t.Fatal(err)
	}
	if n := count(t, db, `SELECT COUNT(*) FROM purges`); n != 2 {
		t.Fatalf("unconfirmed marks = %d", n)
	}
	write(t, away, "task", "t1", map[string]any{"description": "secreto tardío"})
	if err := l.RecordPeerVector(ctx, away.Node(), Vector{}); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-31 * 24 * time.Hour).UTC().Format(time.RFC3339)
	if _, err := db.Exec(`UPDATE peer_vectors SET synced_at = ?`, old); err != nil {
		t.Fatal(err)
	}
	if err := l.Compact(ctx); err != nil {
		t.Fatal(err)
	}
	if n := count(t, db, `SELECT COUNT(*) FROM purges`); n != 0 {
		t.Fatalf("marks after the peer expired = %d", n)
	}

	// The absent peer comes back: it starts from snapshots, then pushes.
	page, err := l.SnapshotPage(ctx, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := away.ApplySnapshot(ctx, SnapshotBatch{Horizon: page.Horizon, Rows: page.Rows, PurgeHorizon: page.PurgeHorizon}); err != nil {
		t.Fatal(err)
	}
	assertGone(t, awayDB)
	vector, err := l.Vector(ctx)
	if err != nil {
		t.Fatal(err)
	}
	ops, err := away.Since(ctx, vector, BatchSize)
	if err != nil {
		t.Fatal(err)
	}
	if err := l.Apply(ctx, ops); err != nil {
		t.Fatal(err)
	}
	assertGone(t, db)
}

func TestStoredMarksApplyAfterUpgrade(t *testing.T) {
	db, l := node(t)
	newTask(t, l)
	purge(t, l)
	// An older version kept the operations without understanding them.
	if _, err := db.Exec(`DELETE FROM purges; INSERT INTO tasks(id, title, created_at, updated_at) VALUES ('t1', 'secreto', '', '')`); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	if n := count(t, db, `SELECT COUNT(*) FROM purges`); n != 2 {
		t.Fatalf("marks = %d", n)
	}
	assertGone(t, db)
}
