package data

import (
	"context"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/oplog"
)

func TestTrashRestorePurgeAndRetention(t *testing.T) {
	ctx := context.Background()
	s := open(t)
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	project, err := s.Projects().Create(ctx, Project{Slug: "demo", Name: "Demo"})
	if err != nil {
		t.Fatal(err)
	}
	task, err := s.Tasks().Create(ctx, Task{Title: "Vieja", ProjectID: &project.ID})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Projects().Archive(ctx, project.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.Restore(ctx, "project", project.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Projects().Get(ctx, project.ID); err != nil {
		t.Fatalf("restored project: %v", err)
	}
	if n, err := s.Purge(ctx, oplog.PurgeManual, []oplog.Target{{Entity: "project", ID: project.ID}}); err != nil || n != 0 {
		t.Fatalf("an active item was purged: %d, %v", n, err)
	}
	if err := s.Projects().Archive(ctx, project.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.ApplyRetention(ctx); err != nil {
		t.Fatal(err)
	}
	if trash, err := s.Trash(ctx); err != nil || len(trash) != 1 || trash[0].Bytes == 0 {
		t.Fatalf("trash before the deadline = %+v, %v", trash, err)
	}
	now = now.Add(31 * 24 * time.Hour)
	if err := s.ApplyRetention(ctx); err != nil {
		t.Fatal(err)
	}
	if trash, err := s.Trash(ctx); err != nil || len(trash) != 0 {
		t.Fatalf("trash after the deadline = %+v, %v", trash, err)
	}
	// The active task of the purged project stays, detached from it.
	got, err := s.Tasks().Get(ctx, task.ID)
	if err != nil || got.ProjectID != nil {
		t.Fatalf("task = %+v, %v", got, err)
	}
}

func TestRetentionOfTaskTakesItsThreads(t *testing.T) {
	ctx := context.Background()
	s := open(t)
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	task, err := s.Tasks().Create(ctx, Task{Title: "Vieja"})
	if err != nil {
		t.Fatal(err)
	}
	other, err := s.Tasks().Create(ctx, Task{Title: "Otra"})
	if err != nil {
		t.Fatal(err)
	}
	create := func(title string, taskID, parent, side *string) string {
		t.Helper()
		th, err := s.Threads().Create(ctx, Thread{Title: title, NodeID: "n", Provider: "claude", TaskID: taskID, ParentID: parent, SideOf: side})
		if err != nil {
			t.Fatal(err)
		}
		return th.ID
	}
	active := create("activo", &task.ID, nil, nil)
	archived := create("archivado", &task.ID, nil, nil)
	child := create("subagente", nil, &active, nil)
	side := create("lateral", nil, nil, &child)
	otherChild := create("subagente de otra tarea", &other.ID, &active, nil)
	loose := create("suelto", nil, nil, nil)
	if err := s.ArchiveThread(ctx, archived); err != nil {
		t.Fatal(err)
	}
	if err := s.Tasks().Archive(ctx, task.ID); err != nil {
		t.Fatal(err)
	}
	check := func(want bool, ids ...string) {
		t.Helper()
		for _, id := range ids {
			if _, err := s.ThreadIncludingArchived(ctx, id); (err == nil) != want {
				t.Errorf("thread %s: err = %v, want present %v", id, err, want)
			}
		}
	}
	if err := s.ApplyRetention(ctx); err != nil {
		t.Fatal(err)
	}
	check(true, active, archived, child, side)
	now = now.Add(31 * 24 * time.Hour)
	if err := s.ApplyRetention(ctx); err != nil {
		t.Fatal(err)
	}
	// A thread that is not archived keeps the task and everything in it.
	check(true, active, archived, child, side)
	if err := s.ArchiveThread(ctx, active); err != nil {
		t.Fatal(err)
	}
	now = now.Add(20 * 24 * time.Hour)
	// The user talked in the side chat after that.
	if _, err := s.db.ExecContext(ctx, `INSERT INTO thread_state (thread_id, node_id, last_activity_at, updated_at) VALUES (?1, 'n', ?2, ?2)
		ON CONFLICT (thread_id) DO UPDATE SET last_activity_at = excluded.last_activity_at`, side, now.Format(time.RFC3339Nano)); err != nil {
		t.Fatal(err)
	}
	now = now.Add(20 * 24 * time.Hour)
	if err := s.ApplyRetention(ctx); err != nil {
		t.Fatal(err)
	}
	check(true, active, archived, child, side)
	now = now.Add(11 * 24 * time.Hour)
	if err := s.ApplyRetention(ctx); err != nil {
		t.Fatal(err)
	}
	check(false, active, archived, child, side)
	check(true, otherChild, loose)
	if ids, err := s.ThreadsPurgedWithTask(ctx); err != nil || len(ids) != 4 {
		t.Fatalf("purged with task = %v, %v", ids, err)
	}
}
