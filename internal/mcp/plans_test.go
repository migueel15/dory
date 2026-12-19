package mcp

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func TestPlanEditBatchMCP(t *testing.T) {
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
	plans := &app.Plans{Store: store}
	deps := &Deps{Store: store, Plans: plans}

	call := agentCaller(t, deps, "th-1")

	task, err := store.Tasks().Create(ctx, data.Task{Title: "Tarea de prueba"})
	if err != nil {
		t.Fatal(err)
	}
	p, err := plans.Write(ctx, task.ID, "## Objetivo\n\nUno\n\n## Validación\n\nDos", 0, "agent")
	if err != nil {
		t.Fatal(err)
	}

	// Empty edits is rejected.
	text, isErr := call("plan_edit", map[string]any{"task_id": task.ID, "edits": []map[string]any{}})
	if !isErr || !strings.HasPrefix(text, "invalid_argument:") {
		t.Fatalf("expected invalid_argument for empty edits, got isErr=%v text=%q", isErr, text)
	}

	// Batch edit applies both changes in one revision increment.
	text, isErr = call("plan_edit", map[string]any{
		"task_id": task.ID,
		"edits": []map[string]any{
			{"old": "Uno", "new": "Uno v2"},
			{"old": "Dos", "new": "Dos v2"},
		},
		"revision": p.Revision,
	})
	if isErr {
		t.Fatalf("plan_edit batch failed: %s", text)
	}
	got, err := plans.Document(ctx, task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Revision != 2 || got.BodyMD != "## Objetivo\n\nUno v2\n\n## Validación\n\nDos v2" {
		t.Fatalf("unexpected plan after batch edit: %+v", got)
	}

	// Stale revision returns revision_conflict.
	text, isErr = call("plan_edit", map[string]any{
		"task_id":  task.ID,
		"edits":    []map[string]any{{"old": "Uno v2", "new": "Uno v3"}},
		"revision": 1,
	})
	if !isErr || !strings.HasPrefix(text, "revision_conflict:") {
		t.Fatalf("expected revision_conflict, got isErr=%v text=%q", isErr, text)
	}
}
