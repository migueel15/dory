package mcp

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/mcp/toolindex"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/runtime"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestCaptainCatalogVisibility(t *testing.T) {
	cat := buildCatalog(&Deps{}, true, true)

	has := func(tools []*sdk.Tool, name string) bool {
		for _, tool := range tools {
			if tool.Name == name {
				return true
			}
		}
		return false
	}

	captainTools := listTools(cat.fullServer(toolindex.ModeCaptain))
	for _, want := range []string{
		"captain_message_user",
		"captain_status_update",
		"captain_thread",
		"captain_answer_request",
		"subagent_spawn",
		"list_threads",
		"thread_send",
		"ask_user",
		"list_tasks",
		"plan_read",
		"artifact_read",
		"automation_list",
	} {
		if !has(captainTools, want) {
			t.Errorf("ModeCaptain missing expected tool %q", want)
		}
	}
	for _, forbid := range []string{
		"terminal_open",
		"terminal_run",
		"start_service",
		"list_services",
		"stop_service",
		"browser_open",
		"browser_tabs",
		"device_list",
		"device_tap",
	} {
		if has(captainTools, forbid) {
			t.Errorf("ModeCaptain should exclude tool %q", forbid)
		}
	}

	for _, mode := range []toolindex.Mode{toolindex.ModeCode, toolindex.ModeChat} {
		tools := listTools(cat.fullServer(mode))
		for _, name := range []string{
			"captain_message_user",
			"captain_status_update",
			"captain_thread",
			"captain_answer_request",
		} {
			if has(tools, name) {
				t.Errorf("mode %q should not expose captain-only tool %q", mode, name)
			}
		}
	}
}

func TestCaptainToolsFunctional(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	db, err := localdb.Open(ctx, filepath.Join(dir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	state := nodestate.New(db)
	rt := runtime.NewManager(db, store, "node-a", dir, state, nil)
	threads := &app.Threads{Store: store, Runtime: rt, Node: "node-a"}

	promoted := "2027-01-01T00:00:00Z"
	capThread := data.Thread{
		ID:                "cap-1",
		NodeID:            "node-a",
		Title:             "Captain",
		Kind:              "implement",
		Mode:              "code",
		Provider:          "codex",
		Model:             "gpt-5",
		CaptainPromotedAt: &promoted,
	}
	if _, err := rt.Register(ctx, capThread, dir, ""); err != nil {
		t.Fatal(err)
	}
	crewThread := data.Thread{
		ID:       "crew-1",
		NodeID:   "node-a",
		Title:    "Crew member",
		Kind:     "implement",
		Mode:     "code",
		Provider: "codex",
		Model:    "gpt-5",
	}
	if _, err := rt.Register(ctx, crewThread, dir, ""); err != nil {
		t.Fatal(err)
	}

	deps := &Deps{
		Store:   store,
		Runtime: rt,
		Threads: threads,
		Node:    Node{ID: "node-a"},
	}
	cat := buildCatalog(deps, false, false)

	callCtx := auth.AsPeer(context.WithValue(ctx, threadKey{}, "cap-1"), "node-a")

	callTool := func(name string, args map[string]any) string {
		t.Helper()
		raw, _ := json.Marshal(args)
		res, err := cat.byName[name].call(callCtx, raw)
		if err != nil {
			t.Fatalf("%s error: %v", name, err)
		}
		if res.IsError {
			t.Fatalf("%s returned error: %s", name, res.Content[0].(*sdk.TextContent).Text)
		}
		return res.Content[0].(*sdk.TextContent).Text
	}

	msgRes := callTool("captain_message_user", map[string]any{"message": "Hola capitán"})
	var msgOut map[string]any
	if err := json.Unmarshal([]byte(msgRes), &msgOut); err != nil {
		t.Fatal(err)
	}
	if msgOut["message_id"] == "" {
		t.Fatalf("expected message_id, got %v", msgOut)
	}

	statusRes := callTool("captain_status_update", map[string]any{"status": "Revisando   PRs"})
	var statusOut map[string]any
	if err := json.Unmarshal([]byte(statusRes), &statusOut); err != nil {
		t.Fatal(err)
	}
	if statusOut["status"] != "Revisando PRs" {
		t.Fatalf("unexpected status: %v", statusOut)
	}

	callTool("captain_thread", map[string]any{"action": "take_over", "thread_id": "crew-1"})
	listRes := callTool("captain_thread", map[string]any{"action": "list"})
	var listOut struct {
		Crew []map[string]any `json:"crew"`
	}
	if err := json.Unmarshal([]byte(listRes), &listOut); err != nil {
		t.Fatal(err)
	}
	if len(listOut.Crew) != 1 || listOut.Crew[0]["id"] != "crew-1" {
		t.Fatalf("expected crew-1 in list, got %v", listOut.Crew)
	}

	callTool("captain_thread", map[string]any{"action": "give_back", "thread_id": "crew-1"})
	listRes = callTool("captain_thread", map[string]any{"action": "list"})
	if err := json.Unmarshal([]byte(listRes), &listOut); err != nil {
		t.Fatal(err)
	}
	if len(listOut.Crew) != 0 {
		t.Fatalf("expected empty crew after give_back, got %v", listOut.Crew)
	}
}
