package app

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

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

func TestMaintenanceRemovesFoldersOfDeletedThreads(t *testing.T) {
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
	cleaned := make(chan struct{}, 8)
	m := &Maintenance{Store: store, Log: log, DataDir: dir, CleanInstances: func() { cleaned <- struct{}{} }}

	folder := func(kind, id string) string { return filepath.Join(dir, kind, id) }
	create := func(title string) string {
		t.Helper()
		th, err := store.Threads().Create(ctx, data.Thread{Title: title, NodeID: "n", Provider: "claude"})
		if err != nil {
			t.Fatal(err)
		}
		return th.ID
	}
	fill := func(id string) {
		t.Helper()
		for _, kind := range []string{"attachments", "scratch", "chats", "worktrees"} {
			if err := os.MkdirAll(folder(kind, id), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(folder(kind, id), "video.webm"), []byte("x"), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	exists := func(path string) bool { _, err := os.Stat(path); return err == nil }
	expect := func(id string, want bool, kinds ...string) {
		t.Helper()
		for _, kind := range kinds {
			if exists(folder(kind, id)) != want {
				t.Errorf("%s/%s exists = %v, want %v", kind, id, !want, want)
			}
		}
	}

	leftover, deleted, shared, alive := create("resto"), create("borrado"), create("compartido"), create("vivo")
	const unknown = "from-another-node"
	for _, id := range []string{leftover, deleted, shared, alive, unknown} {
		fill(id)
	}
	// The live thread works inside the scratch folder of a deleted one.
	if _, err := db.ExecContext(ctx, `INSERT INTO thread_runtime (thread_id, worktree_path) VALUES (?, ?)
		ON CONFLICT (thread_id) DO UPDATE SET worktree_path = excluded.worktree_path`,
		alive, filepath.Join(folder("scratch", shared), "sub")); err != nil {
		t.Fatal(err)
	}

	// Deleted before this cleanup existed: only the periodic pass finds it.
	if err := store.PurgeThreads(ctx, []string{leftover}); err != nil {
		t.Fatal(err)
	}
	expect(leftover, true, "attachments")
	m.removeOrphans(ctx)
	<-cleaned
	expect(leftover, false, "attachments", "scratch", "chats")

	log.OnPurge = m.Purged
	if err := store.PurgeThreads(ctx, []string{deleted, shared}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-cleaned:
	case <-time.After(10 * time.Second):
		t.Fatal("deleting a thread did not clean its folders")
	}
	expect(deleted, false, "attachments", "scratch", "chats")
	expect(deleted, true, "worktrees")
	expect(shared, false, "attachments", "chats")
	expect(shared, true, "scratch")
	expect(alive, true, "attachments", "scratch", "chats")
	expect(unknown, true, "attachments", "scratch", "chats")
}

func TestMaintenanceRemovesWorktreesOfDeletedTask(t *testing.T) {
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
	repo := filepath.Join(dir, "repo")
	git := func(args ...string) {
		t.Helper()
		args = append([]string{"-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com"}, args...)
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	if err := os.MkdirAll(repo, 0o700); err != nil {
		t.Fatal(err)
	}
	git("init", "-q")
	git("commit", "-q", "--allow-empty", "-m", "inicio")
	task, err := store.Tasks().Create(ctx, data.Task{Title: "tarea"})
	if err != nil {
		t.Fatal(err)
	}
	worktree := func(taskID *string) (string, string) {
		t.Helper()
		th, err := store.Threads().Create(ctx, data.Thread{Title: "hilo", NodeID: "n", Provider: "claude", TaskID: taskID})
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(dir, "worktrees", "demo", th.ID)
		git("worktree", "add", "-q", "-b", "b-"+th.ID, path)
		return th.ID, path
	}
	_, clean := worktree(&task.ID)
	_, dirty := worktree(&task.ID)
	loose, kept := worktree(nil)
	if err := os.WriteFile(filepath.Join(dirty, "a.txt"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := store.Tasks().Archive(ctx, task.ID); err != nil {
		t.Fatal(err)
	}
	if n, err := store.Purge(ctx, oplog.PurgeManual, []oplog.Target{{Entity: "task", ID: task.ID}}); err != nil || n != 1 {
		t.Fatalf("purge = %d, %v", n, err)
	}
	if err := store.PurgeThreads(ctx, []string{loose}); err != nil {
		t.Fatal(err)
	}
	m.removeOrphans(ctx)
	for path, want := range map[string]bool{clean: false, dirty: true, kept: true} {
		if _, err := os.Stat(path); (err == nil) != want {
			t.Errorf("%s: err = %v, want present %v", path, err, want)
		}
	}
}
