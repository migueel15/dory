package data

import (
	"context"
	"reflect"
	"testing"
)

func TestFavoriteModels(t *testing.T) {
	store := open(t)

	ctx := context.Background()
	got, err := store.FavoriteModels(ctx)
	if err != nil {
		t.Fatalf("initial FavoriteModels: %v", err)
	}
	if len(got) != 0 {
		t.Fatalf("expected empty favorites, got %v", got)
	}

	saved, err := store.SetFavoriteModels(ctx, []FavoriteModel{
		{Provider: "claude", Model: "claude-opus-4-6"},
		{Provider: "antigravity", Model: "gemini-4-neon"},
		{Provider: "claude", Model: "claude-opus-4-6"},
		{Provider: " ", Model: "ignored"},
	})
	if err != nil {
		t.Fatalf("SetFavoriteModels: %v", err)
	}
	want := []FavoriteModel{
		{Provider: "claude", Model: "claude-opus-4-6"},
		{Provider: "antigravity", Model: "gemini-4-neon"},
	}
	if !reflect.DeepEqual(saved, want) {
		t.Fatalf("saved = %v, want %v", saved, want)
	}

	got, err = store.FavoriteModels(ctx)
	if err != nil {
		t.Fatalf("FavoriteModels after save: %v", err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got = %v, want %v", got, want)
	}
}
