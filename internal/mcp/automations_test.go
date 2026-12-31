package mcp

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/automation"
	"github.com/migueel15/dory/internal/config"
	"github.com/migueel15/dory/internal/data"
)

func TestAutomationAgentsAcrossThreads(t *testing.T) {
	ctx := t.Context()
	store, parent := modeStore(t) // chat profile
	child, err := store.Threads().Create(ctx, data.Thread{
		NodeID: "infra-admin", ParentID: &parent.ID, Provider: "claude", Mode: "code", RuntimeMode: "full-access",
	})
	if err != nil {
		t.Fatal(err)
	}
	engine := automation.New(automation.Options{
		Store: store, Node: parent.NodeID, Threads: &app.Threads{},
		Nodes: func(context.Context) []automation.Node {
			return []automation.Node{{ID: parent.NodeID, Online: true}, {ID: child.NodeID, Online: true}}
		},
	})
	deps := &Deps{Store: store, Automations: engine}
	h := auth.Middleware(nil, config.Config{}, testAgentSecret)(Handler(deps))
	type args = map[string]any
	call := func(thread, name string, in args) string {
		t.Helper()
		var text string
		var failed bool
		if thread == parent.ID {
			text, failed = callToolQuery(t, h, thread, "tools=deferred", "tool_call", args{"name": name, "arguments": in})
		} else {
			text, failed = callTool(t, h, thread, name, in)
		}
		if failed {
			t.Fatalf("%s: %s", name, text)
		}
		return text
	}
	trigger := args{"source": "schedule", "schedule": args{"every_minutes": 10}}
	raw := call(child.ID, "automation_create", args{
		"name": "demo", "thread_id": "", "node_id": child.NodeID, "trigger": trigger,
		"actions": []args{{"kind": "thread", "thread_id": parent.ID, "instructions": "revisar", "fresh_session": true}},
	})
	var rule automation.Automation
	if err := json.Unmarshal([]byte(raw), &rule); err != nil || rule.CreatedIn != child.ID || rule.ThreadID != "" || rule.NodeID != child.NodeID {
		t.Fatalf("child rule: %s, %v", raw, err)
	}
	id := args{"id": rule.ID}
	if !strings.Contains(call(parent.ID, "automation_list", args{}), rule.ID) ||
		!strings.Contains(call(parent.ID, "automation_options", args{}), child.NodeID) {
		t.Fatal("missing rule or evaluator")
	}
	call(parent.ID, "automation_update", args{"id": rule.ID, "node_id": parent.NodeID, "name": "edited"})
	a, err := engine.Get(ctx, automation.Actor{}, rule.ID)
	if err != nil || a.NodeID != parent.NodeID || a.CreatedIn != child.ID || a.Name != "edited" ||
		len(a.Actions) != 1 || !a.Actions[0].FreshSession || a.Actions[0].ThreadID != parent.ID {
		t.Fatalf("partial edit lost fields: %+v, %v", a, err)
	}
	call(parent.ID, "automation_pause", id)
	if strings.Contains(call(parent.ID, "automation_list", args{"active_only": true}), rule.ID) {
		t.Fatal("listed paused rule as active")
	}
	call(parent.ID, "automation_resume", id)
	call(parent.ID, "automation_test", id)
	raw = call(parent.ID, "automation_runs", id)
	var runs []automation.Run
	if err := json.Unmarshal([]byte(raw), &runs); err != nil || len(runs) != 1 || !runs[0].Test {
		t.Fatalf("runs: %s, %v", raw, err)
	}
	call(parent.ID, "automation_cancel_run", args{"id": rule.ID, "run_id": runs[0].ID})
	if !strings.Contains(call(parent.ID, "automation_runs", id), automation.RunCancelled) {
		t.Fatal("run not cancelled")
	}
	call(parent.ID, "automation_delete", id)
	raw = call(parent.ID, "automation_create", args{"name": "subscription", "thread_id": child.ID, "trigger": trigger, "actions": []args{{"kind": "notify"}}})
	var sub automation.Automation
	if err := json.Unmarshal([]byte(raw), &sub); err != nil || sub.NodeID != child.NodeID || sub.CreatedIn != parent.ID || sub.ThreadID != child.ID {
		t.Fatalf("subscription: %s, %v", raw, err)
	}
	if !strings.Contains(call(child.ID, "automation_list", args{"thread_id": child.ID}), sub.ID) {
		t.Fatal("subscription missing")
	}
	if _, failed := callMCP(t, newTestHandler(t, deps), "/mcp?thread="+parent.ID, "automation_list", args{}); !failed {
		t.Fatal("account token impersonated a full-access thread")
	}
	if _, err := store.Threads().Patch(ctx, child.ID, data.Fields{"runtime_mode": "approval-required"}); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"automation_test", "automation_cancel_run", "automation_options"} {
		text, failed := callToolQuery(t, h, child.ID, "tools=deferred", "tool_call", args{"name": name, "arguments": args{
			"id": sub.ID, "run_id": "x", "full_access": true, "runtime_mode": "full-access", "thread_id": parent.ID,
		}})
		if !failed || !strings.Contains(text, "forbidden") {
			t.Errorf("%s accepted restricted agent or wrong error: %s", name, text)
		}
	}
	call(child.ID, "automation_pause", args{"id": sub.ID})
}
