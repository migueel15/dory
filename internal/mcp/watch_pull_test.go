package mcp

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/automation"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func watchEnv(t *testing.T) (*data.Store, *automation.Service, data.Thread, data.Repository) {
	t.Helper()
	ctx := t.Context()
	db, err := localdb.Open(ctx, filepath.Join(t.TempDir(), "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	node := log.Node()
	p, err := store.Projects().Create(ctx, data.Project{Slug: "demo", Name: "Demo"})
	if err != nil {
		t.Fatal(err)
	}
	r, err := store.Repositories().Create(ctx, data.Repository{
		ProjectID: p.ID, RemoteURL: "https://github.com/org/demo.git", DefaultBranch: "main",
	})
	if err != nil {
		t.Fatal(err)
	}
	th, err := store.Threads().Create(ctx, data.Thread{ProjectID: &p.ID, NodeID: node, Title: "Test", Branch: "feat/watch"})
	if err != nil {
		t.Fatal(err)
	}
	engine := automation.New(automation.Options{
		Store: store, Node: node,
		Nodes: func(context.Context) []automation.Node {
			return []automation.Node{{ID: node, Online: true}}
		},
	})
	return store, engine, th, r
}

func TestWatchPullAutoLinksAndIsIdempotent(t *testing.T) {
	ctx := t.Context()
	store, engine, th, _ := watchEnv(t)
	deps := &Deps{Store: store, Automations: engine}
	call := agentCaller(t, deps, th.ID)

	callWatch := func(args map[string]any) automation.Automation {
		t.Helper()
		text, failed := call("watch_pull", args)
		if failed {
			t.Fatalf("watch_pull: %s", text)
		}
		var a automation.Automation
		if err := json.Unmarshal([]byte(text), &a); err != nil {
			t.Fatalf("watch_pull result: %s, %v", text, err)
		}
		return a
	}

	a := callWatch(map[string]any{"repo": "org/demo", "number": 12})
	if a.ID == "" || !a.Trigger.Watch || a.Trigger.Repo != "org/demo" || a.Trigger.Number != 12 || a.Status != automation.StatusActive {
		t.Fatalf("watch = %+v", a)
	}
	if len(a.Trigger.Types) != len(automation.WatchTypes) {
		t.Fatalf("types = %+v", a.Trigger.Types)
	}
	links, err := store.ThreadPulls().ListByThread(ctx, th.ID)
	if err != nil || len(links) != 1 || links[0].Number != 12 || links[0].LinkedBy != "mcp" {
		t.Fatalf("thread pulls = %+v, %v", links, err)
	}
	again := callWatch(map[string]any{"repo": "org/demo", "number": 12})
	if again.ID != a.ID {
		t.Fatalf("watch duplicated: %s != %s", again.ID, a.ID)
	}
	rules, err := engine.List(ctx, automation.Actor{}, th.ID)
	if err != nil || len(rules) != 1 {
		t.Fatalf("rules = %+v, %v", rules, err)
	}

	byURL := callWatch(map[string]any{"url": "https://github.com/org/demo/pull/13"})
	if byURL.Trigger.Number != 13 || byURL.Trigger.Repo != "org/demo" || byURL.Trigger.Watch != true {
		t.Fatalf("watch by url = %+v", byURL)
	}
	detected := callWatch(map[string]any{"repo": "org/demo", "branch": "feat/watch"})
	if detected.ID != a.ID {
		t.Fatalf("branch detection duplicated: %s != %s", detected.ID, a.ID)
	}
}

func TestUnwatchPullKeepsCustomAutomationsAndLinks(t *testing.T) {
	ctx := t.Context()
	store, engine, th, _ := watchEnv(t)
	_, err := engine.Create(ctx, automation.Actor{}, automation.Input{
		Name: "custom", ThreadID: th.ID,
		Trigger: automation.Trigger{Source: "github", Types: []string{"ci.finished"}, Repo: "org/demo", Number: 12},
		Actions: []automation.Action{{Kind: automation.ActionNotify}},
	})
	if err != nil {
		t.Fatal(err)
	}
	deps := &Deps{Store: store, Automations: engine}
	call := agentCaller(t, deps, th.ID)
	if text, failed := call("watch_pull", map[string]any{"repo": "org/demo", "number": 12}); failed {
		t.Fatalf("watch_pull: %s", text)
	}
	text, failed := call("unwatch_pull", map[string]any{"repo": "org/demo", "number": 12})
	if failed {
		t.Fatalf("unwatch_pull: %s", text)
	}
	var out struct {
		Unwatched bool     `json:"unwatched"`
		Count     int      `json:"count"`
		Removed   []string `json:"removed"`
	}
	if err := json.Unmarshal([]byte(text), &out); err != nil || !out.Unwatched || out.Count != 1 || len(out.Removed) != 1 {
		t.Fatalf("unwatch result = %s, %v", text, err)
	}
	rules, err := engine.List(ctx, automation.Actor{}, th.ID)
	if err != nil || len(rules) != 1 || rules[0].Name != "custom" || rules[0].Trigger.Watch {
		t.Fatalf("rules = %+v, %v", rules, err)
	}
	links, err := store.ThreadPulls().ListByThread(ctx, th.ID)
	if err != nil || len(links) != 1 || links[0].Number != 12 {
		t.Fatalf("link was removed: %+v, %v", links, err)
	}
}

func TestLinkPullAutoWatchesWhenConfigured(t *testing.T) {
	ctx := t.Context()
	store, engine, th, _ := watchEnv(t)
	deps := &Deps{Store: store, Automations: engine, WatchPullsOnLink: func() bool { return true }}
	call := agentCaller(t, deps, th.ID)
	if text, failed := call("link_pull", map[string]any{"repo": "org/demo", "number": 12}); failed {
		t.Fatalf("link_pull: %s", text)
	}
	rules, err := engine.List(ctx, automation.Actor{}, th.ID)
	if err != nil || len(rules) != 1 || !rules[0].Trigger.Watch || rules[0].Trigger.Number != 12 || rules[0].Status != automation.StatusActive {
		t.Fatalf("auto watch rules = %+v, %v", rules, err)
	}

	off := &Deps{Store: store, Automations: engine, WatchPullsOnLink: func() bool { return false }}
	if text, failed := agentCaller(t, off, th.ID)("link_pull", map[string]any{"repo": "org/demo", "number": 13}); failed {
		t.Fatalf("link_pull off: %s", text)
	}
	rules, err = engine.List(ctx, automation.Actor{}, th.ID)
	if err != nil || len(rules) != 1 {
		t.Fatalf("watch created with setting off: %+v, %v", rules, err)
	}
}
