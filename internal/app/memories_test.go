package app

import (
	"fmt"
	"testing"

	"github.com/migueel15/dory/internal/data"
)

func TestRecallFiltersBeforeLimit(t *testing.T) {
	ctx := t.Context()
	store := openAppStore(t)
	m := &Memories{Store: store}
	a, err := store.Projects().Create(ctx, data.Project{Slug: "a", Name: "A"})
	if err != nil {
		t.Fatal(err)
	}
	b, err := store.Projects().Create(ctx, data.Project{Slug: "b", Name: "B"})
	if err != nil {
		t.Fatal(err)
	}
	for i := range 150 {
		if _, err := m.Remember(ctx, RememberInput{Scope: "project", ScopeID: a.ID, Title: fmt.Sprintf("ruido %d", i), Content: "worktree ajeno worktree"}); err != nil {
			t.Fatal(err)
		}
	}
	want, err := m.Remember(ctx, RememberInput{Scope: "project", ScopeID: b.ID, Title: "buena", Content: "worktree"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := m.Recall(ctx, RecallInput{Query: "worktree", ProjectID: b.ID})
	if err != nil || len(got) != 1 || got[0].ID != want.ID {
		t.Fatalf("recall of project b: %+v, %v", got, err)
	}
	if got, err = m.Recall(ctx, RecallInput{Query: "worktree"}); err != nil || len(got) != RecallLimit {
		t.Fatalf("default limit: got %d, %v", len(got), err)
	}
	if got, err = m.Recall(ctx, RecallInput{ID: want.ID}); err != nil || len(got) != 1 || got[0].Content != "worktree" {
		t.Fatalf("recall by id: %+v, %v", got, err)
	}
}

func TestRememberUpdatesSameTitle(t *testing.T) {
	ctx := t.Context()
	store := openAppStore(t)
	m := &Memories{Store: store}
	p, err := store.Projects().Create(ctx, data.Project{Slug: "p", Name: "P"})
	if err != nil {
		t.Fatal(err)
	}
	first, err := m.Remember(ctx, RememberInput{Scope: "project", ScopeID: p.ID, Title: "Regla", Content: "vieja"})
	if err != nil {
		t.Fatal(err)
	}
	second, err := m.Remember(ctx, RememberInput{Scope: "project", ScopeID: p.ID, Title: "Regla", Content: "nueva"})
	if err != nil || second.ID != first.ID || second.Content != "nueva" {
		t.Fatalf("same title made a new memory: %+v, %v", second, err)
	}
}
