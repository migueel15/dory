package app

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func TestMaintenanceCompactAndAttachments(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	db, err := localdb.Open(ctx, filepath.Join(dir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	m := &Maintenance{Store: store, Log: log, DataDir: dir}
	var ids []string
	for _, title := range []string{"primera", "segunda", "tercera"} {
		task, err := store.Tasks().Create(ctx, data.Task{Title: title})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, task.ID)
		if err := os.MkdirAll(filepath.Join(dir, "attachments", "tasks", task.ID), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	log.OnPurge = m.Purged
	if err := store.Tasks().Archive(ctx, ids[0]); err != nil {
		t.Fatal(err)
	}
	if n, err := store.Purge(ctx, oplog.PurgeManual, []oplog.Target{{Entity: "task", ID: ids[0]}}); err != nil || n != 1 {
		t.Fatalf("purge = %d, %v", n, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "attachments", "tasks", ids[0])); !os.IsNotExist(err) {
		t.Fatalf("attachments of the purged task remain: %v", err)
	}
	if err := m.Compact(ctx); err != nil {
		t.Fatal(err)
	}
	hits, err := store.Search(ctx, "tercera", 10)
	if err != nil || len(hits) != 1 || hits[0].ID != ids[2] {
		t.Fatalf("search after vacuum = %+v, %v", hits, err)
	}
}
