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
