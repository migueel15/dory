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

func TestArtifactRenameAndTitleOnWriteEdit(t *testing.T) {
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
	artifacts := &app.Artifacts{Store: store}
	deps := &Deps{Store: store, Artifacts: artifacts}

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

	a, err := artifacts.Create(ctx, app.NewArtifact{Title: "Sin título", Body: "Borrador inicial", Author: "user"})
	if err != nil {
		t.Fatal(err)
	}

	// artifact_rename updates title without changing body or revision.
	text, isErr := call("artifact_rename", map[string]any{"id": a.ID, "title": "Plan de despliegue"})
	if isErr {
		t.Fatalf("artifact_rename failed: %s", text)
	}
	got, err := artifacts.Get(ctx, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Title != "Plan de despliegue" || got.Body != "Borrador inicial" || got.Revision != 1 {
		t.Fatalf("unexpected artifact after rename: %+v", got)
	}

	// artifact_rename rejects blank title.
	text, isErr = call("artifact_rename", map[string]any{"id": a.ID, "title": "   "})
	if !isErr || !strings.HasPrefix(text, "invalid_argument:") {
		t.Fatalf("expected invalid_argument for blank title, got isErr=%v text=%q", isErr, text)
	}

	// artifact_write with optional title updates both body and title.
	text, isErr = call("artifact_write", map[string]any{"id": a.ID, "body": "Contenido v2", "revision": got.Revision, "title": "Guía de despliegue"})
	if isErr {
		t.Fatalf("artifact_write with title failed: %s", text)
	}
	got, err = artifacts.Get(ctx, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Title != "Guía de despliegue" || got.Body != "Contenido v2" || got.Revision != 2 {
		t.Fatalf("unexpected artifact after write+title: %+v", got)
	}

	// artifact_write with whitespace-only title fails before mutating body.
	text, isErr = call("artifact_write", map[string]any{"id": a.ID, "body": "No debe guardarse", "revision": got.Revision, "title": "  "})
	if !isErr || !strings.HasPrefix(text, "invalid_argument:") {
		t.Fatalf("expected invalid_argument for blank title on write, got isErr=%v text=%q", isErr, text)
	}
	got, _ = artifacts.Get(ctx, a.ID)
	if got.Body != "Contenido v2" || got.Revision != 2 {
		t.Fatalf("artifact mutated on invalid title: %+v", got)
	}

	// artifact_edit with optional title updates both body and title.
	text, isErr = call("artifact_edit", map[string]any{
		"id":    a.ID,
		"edits": []map[string]any{{"old": "v2", "new": "v3"}},
		"title": "Guía de despliegue v3",
	})
	if isErr {
		t.Fatalf("artifact_edit with title failed: %s", text)
	}
	got, err = artifacts.Get(ctx, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Title != "Guía de despliegue v3" || got.Body != "Contenido v3" || got.Revision != 3 {
		t.Fatalf("unexpected artifact after edit+title: %+v", got)
	}

	// artifact_edit failure does not rename the artifact.
	text, isErr = call("artifact_edit", map[string]any{
		"id":    a.ID,
		"edits": []map[string]any{{"old": "inexistente", "new": "x"}},
		"title": "No debe renombrar",
	})
	if !isErr {
		t.Fatalf("expected error for missing old text, got %s", text)
	}
	got, _ = artifacts.Get(ctx, a.ID)
	if got.Title != "Guía de despliegue v3" {
		t.Fatalf("title changed despite failed edit: %+v", got)
	}

	// artifact_edit rejects empty edits array.
	text, isErr = call("artifact_edit", map[string]any{
		"id":    a.ID,
		"edits": []map[string]any{},
	})
	if !isErr || !strings.HasPrefix(text, "invalid_argument:") {
		t.Fatalf("expected invalid_argument for empty edits, got isErr=%v text=%q", isErr, text)
	}

	// artifact_edit applies multiple edits atomically on an app artifact (+1 revision).
	appArt, err := artifacts.Create(ctx, app.NewArtifact{
		Kind:   "app",
		Title:  "Sin título",
		Body:   "export default function App() { const a = 1; const b = 2; return <div>{a + b}</div>; }",
		Author: "user",
	})
	if err != nil {
		t.Fatal(err)
	}
	text, isErr = call("artifact_edit", map[string]any{
		"id": appArt.ID,
		"edits": []map[string]any{
			{"old": "const a = 1;", "new": "const a = 10;"},
			{"old": "const b = 2;", "new": "const b = 20;"},
		},
		"revision": appArt.Revision,
		"title":    "Suma interactiva",
	})
	if isErr {
		t.Fatalf("batch artifact_edit on app failed: %s", text)
	}
	gotApp, err := artifacts.Get(ctx, appArt.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotApp.Revision != 2 || gotApp.Title != "Suma interactiva" || !strings.Contains(gotApp.Body, "const a = 10;") || !strings.Contains(gotApp.Body, "const b = 20;") {
		t.Fatalf("unexpected app artifact after batch edit: %+v", gotApp)
	}

	// artifact_edit with stale revision returns revision_conflict.
	text, isErr = call("artifact_edit", map[string]any{
		"id":       appArt.ID,
		"edits":    []map[string]any{{"old": "const a = 10;", "new": "const a = 99;"}},
		"revision": 1,
	})
	if !isErr || !strings.HasPrefix(text, "revision_conflict:") {
		t.Fatalf("expected revision_conflict, got isErr=%v text=%q", isErr, text)
	}
}
