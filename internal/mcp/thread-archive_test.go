package mcp

import (
	"context"
	"path/filepath"
	"slices"
	"testing"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/runtime"
)

func TestArchiveSelection(t *testing.T) {
	ctx := t.Context()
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
	rt := runtime.NewManager(db, store, log.Node(), dir, nodestate.New(db), nil, selectionProvider{})
	s := &Deps{
		Store: store, Runtime: rt, Node: Node{ID: log.Node(), Name: "here"},
		Peers:   fakePeers{{ID: "n2", Name: "server"}},
		Threads: &app.Threads{Store: store, Runtime: rt, Node: log.Node(), DataDir: dir},
	}
	projects := map[string]*string{"": nil}
	for _, slug := range []string{"a", "b"} {
		p, err := store.Projects().Create(ctx, data.Project{Slug: slug, Name: slug})
		if err != nil {
			t.Fatal(err)
		}
		projects[slug] = &p.ID
	}
	names := map[string]string{}
	add := func(name, project, node, provider string, parent *string) string {
		th, err := store.Threads().Create(ctx, data.Thread{Title: name, ProjectID: projects[project], NodeID: node, Provider: provider, ParentID: parent, Status: "idle"})
		if err != nil {
			t.Fatal(err)
		}
		names[th.ID] = name
		return th.ID
	}
	a1 := add("a1", "a", log.Node(), "test", nil)
	add("sub", "a", log.Node(), "other", &a1)
	add("a2", "a", "n2", "other", nil)
	add("b1", "b", log.Node(), "test", nil)
	self := add("chat", "", log.Node(), "other", nil)

	for _, tc := range []struct {
		name string
		in   threadArchiveInput
		want []string
	}{
		{"all", threadArchiveInput{All: true}, []string{"a1", "a2", "b1", "chat"}},
		{"one project", threadArchiveInput{Projects: []string{"a"}}, []string{"a1", "a2"}},
		{"several projects", threadArchiveInput{Projects: []string{"a", "B"}}, []string{"a1", "a2", "b1"}},
		{"disconnected node", threadArchiveInput{Environments: []string{"server"}}, []string{"a2"}},
		{"several nodes", threadArchiveInput{Environments: []string{"server", "here"}}, []string{"a1", "a2", "b1", "chat"}},
		{"provider", threadArchiveInput{Providers: []string{"Test"}}, []string{"a1", "b1"}},
		{"combined", threadArchiveInput{Projects: []string{"a"}, Providers: []string{"test"}}, []string{"a1"}},
	} {
		ids, err := selectThreads(ctx, s, tc.in)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		var got []string
		for _, id := range ids {
			got = append(got, names[id])
		}
		slices.Sort(got)
		if !slices.Equal(got, tc.want) {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}

	callCtx := context.WithValue(ctx, threadKey{}, self)
	for name, in := range map[string]threadArchiveInput{
		"empty ids":        {ThreadIDs: []string{}},
		"empty filter":     {Projects: []string{}, Providers: []string{"test"}},
		"blank value":      {Projects: []string{" "}},
		"all and filter":   {All: true, Projects: []string{"a"}},
		"ids and filter":   {ThreadIDs: []string{a1}, Projects: []string{"a"}},
		"unknown project":  {Projects: []string{"a", "nope"}},
		"unknown node":     {Environments: []string{"nope"}},
		"unknown provider": {Providers: []string{"nope"}},
	} {
		if !in.batch() {
			t.Errorf("%s would archive the calling thread", name)
		}
		if _, err := archiveBatch(callCtx, s, in); err == nil {
			t.Errorf("%s accepted", name)
		}
	}

	out, err := archiveBatch(callCtx, s, threadArchiveInput{All: true})
	if err != nil {
		t.Fatal(err)
	}
	res := out.(map[string]any)
	failed := res["failed"].([]app.ArchiveFailure)
	if len(res["archived"].([]string)) != 3 || len(failed) != 1 || failed[0].Title != "a2" || res["scheduled"] != false {
		t.Errorf("all: %+v", res)
	}
	if _, err := store.Threads().Get(ctx, self); err != nil {
		t.Errorf("the calling thread was archived: %v", err)
	}
}
