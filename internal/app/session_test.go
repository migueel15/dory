package app

import (
	"testing"

	"github.com/migueel15/dory/internal/data"
)

func TestSessionStart(t *testing.T) {
	ctx := t.Context()
	store := openAppStore(t)
	mem := &Memories{Store: store}
	projects := &Projects{Store: store}
	a, err := store.Projects().Create(ctx, data.Project{Slug: "a", Name: "A"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Projects().Create(ctx, data.Project{Slug: "b", Name: "B"}); err != nil {
		t.Fatal(err)
	}
	if _, err := mem.Remember(ctx, RememberInput{Title: "Global", Content: "g"}); err != nil {
		t.Fatal(err)
	}
	if _, err := mem.Remember(ctx, RememberInput{Scope: "project", ScopeID: a.ID, Title: "De A", Content: "x"}); err != nil {
		t.Fatal(err)
	}
	open, err := store.Tasks().Create(ctx, data.Task{Title: "Abierta", ProjectID: &a.ID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Tasks().Create(ctx, data.Task{Title: "Hecha", ProjectID: &a.ID, Stage: "cancelled"}); err != nil {
		t.Fatal(err)
	}
	s := &Session{Node: "n1", Tasks: &Tasks{Store: store, Plans: &Plans{Store: store}}, Memories: mem, Projects: projects}

	out, err := s.Start(ctx, FindInput{Project: "zzz"})
	global, _ := out["memories"].([]MemoryEntry)
	if err != nil || out["project_match"] != "none" || len(global) != 1 || global[0].Title != "Global" {
		t.Fatalf("unknown project: %v %v", out, err)
	}
	out, err = s.Start(ctx, FindInput{Project: "a"})
	if err != nil {
		t.Fatal(err)
	}
	p, _ := out["project"].(map[string]any)
	tasks, _ := p["open_tasks"].([]TaskEntry)
	memories, _ := p["memories"].([]MemoryEntry)
	if len(tasks) != 1 || tasks[0].ID != open.ID || len(memories) != 1 || memories[0].Title != "De A" {
		t.Fatalf("project data: %+v %+v", tasks, memories)
	}
}
