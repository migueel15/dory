package mcp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/config"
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

	const secret = "test-agent-secret"
	handler := auth.Middleware(nil, config.Config{}, secret)(Handler(deps))
	call := func(name string, args map[string]any) (string, bool) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{
			"jsonrpc": "2.0", "id": 1, "method": "tools/call",
			"params": map[string]any{"name": name, "arguments": args},
		})
		req := httptest.NewRequestWithContext(ctx, "POST", "/mcp?thread=th-1", strings.NewReader(string(body)))
		req.Header.Set("Accept", "application/json, text/event-stream")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+auth.AgentMCPToken(secret, "th-1"))
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		var reply struct {
			Result struct {
				Content []struct{ Text string }
				IsError bool
			}
		}
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &reply) != nil || len(reply.Result.Content) != 1 {
			t.Fatalf("MCP %s response %d: %s", name, rec.Code, rec.Body)
		}
		return reply.Result.Content[0].Text, reply.Result.IsError
	}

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
