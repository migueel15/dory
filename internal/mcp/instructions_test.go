package mcp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/agentinstructions"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/config"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func TestInstructionTools(t *testing.T) {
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
	instructions := agentinstructions.New(store)
	deps := &Deps{Store: store, Instructions: instructions, Node: Node{ID: log.Node(), Name: "local"}}
	const secret = "test-instructions-secret"
	handler := auth.Middleware(nil, config.Config{}, secret)(Handler(deps))

	call := func(name string, args map[string]any) (string, bool) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{
			"jsonrpc": "2.0", "id": 1, "method": "tools/call",
			"params": map[string]any{"name": name, "arguments": args},
		})
		req := httptest.NewRequestWithContext(context.Background(), "POST", "/mcp?thread=th-1", strings.NewReader(string(body)))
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

	if text, isErr := call("instructions_read", map[string]any{}); isErr || !strings.Contains(text, `"general"`) || !strings.Contains(text, `"code"`) {
		t.Fatalf("instructions_read empty: isErr=%v text=%s", isErr, text)
	}
	text, isErr := call("instructions_write", map[string]any{"doc": "general", "body_md": "Sé breve."})
	if isErr || !strings.Contains(text, `"version":1`) {
		t.Fatalf("instructions_write: isErr=%v text=%s", isErr, text)
	}
	if text, isErr = call("instructions_edit", map[string]any{
		"doc":          "general",
		"replacements": []map[string]string{{"old": "breve", "new": "muy breve"}},
	}); isErr || !strings.Contains(text, `"version":2`) {
		t.Fatalf("instructions_edit: isErr=%v text=%s", isErr, text)
	}
	// An edit that misses any old text is rejected without saving.
	if text, isErr = call("instructions_edit", map[string]any{
		"doc":          "general",
		"replacements": []map[string]string{{"old": "Sé", "new": "Eres"}, {"old": "no está", "new": "x"}},
	}); !isErr {
		t.Fatalf("a failed replacement must fail: %s", text)
	}
	docs, err := instructions.Get(ctx)
	if err != nil || docs.General.BodyMD != "Sé muy breve." || docs.General.Version != 2 {
		t.Fatalf("stored docs %+v %v", docs, err)
	}
	if text, isErr = call("instructions_read", map[string]any{"doc": "code"}); isErr || !strings.Contains(text, `"version":0`) {
		t.Fatalf("instructions_read code: isErr=%v text=%s", isErr, text)
	}
	if text, isErr = call("instructions_read", map[string]any{"doc": "otro"}); !isErr || !strings.Contains(text, "general or code") {
		t.Fatalf("unknown doc must fail: isErr=%v text=%s", isErr, text)
	}
}
