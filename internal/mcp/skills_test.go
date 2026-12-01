package mcp

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/config"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func TestSkillTools(t *testing.T) {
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

	deps := &Deps{Store: store, Node: Node{ID: log.Node(), Name: "local"}}
	const secret = "test-skill-secret"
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

	// 1. save_skill
	text, isErr := call("save_skill", map[string]any{
		"name":        "demo-skill",
		"description": "Demo description",
		"body_md":     "Do demo things.",
		"harnesses":   []string{"claude"},
	})
	if isErr {
		t.Fatalf("save_skill failed: %s", text)
	}
	var saved skillSummary
	if err := json.Unmarshal([]byte(text), &saved); err != nil || saved.ID == "" || saved.Name != "demo-skill" {
		t.Fatalf("unexpected save_skill reply: %s", text)
	}

	// 2. skill_write_file (text, base64, source_path)
	if text, isErr = call("skill_write_file", map[string]any{
		"skill":   "demo-skill",
		"path":    "scripts/run.sh",
		"content": "#!/bin/sh\necho hi\n",
	}); isErr {
		t.Fatalf("skill_write_file text failed: %s", text)
	}
	pngBytes := []byte{0x89, 'P', 'N', 'G', 0x00, 0x01}
	if text, isErr = call("skill_write_file", map[string]any{
		"skill":  saved.ID,
		"path":   "assets/logo.png",
		"base64": base64.StdEncoding.EncodeToString(pngBytes),
	}); isErr {
		t.Fatalf("skill_write_file base64 failed: %s", text)
	}
	srcFile := filepath.Join(dir, "extra.txt")
	if err := os.WriteFile(srcFile, []byte("from disk"), 0o644); err != nil {
		t.Fatal(err)
	}
	if text, isErr = call("skill_write_file", map[string]any{
		"skill":       "demo-skill",
		"path":        "templates/extra.txt",
		"source_path": srcFile,
	}); isErr {
		t.Fatalf("skill_write_file source_path failed: %s", text)
	}

	// 3. list_skills
	text, isErr = call("list_skills", map[string]any{})
	if isErr {
		t.Fatalf("list_skills failed: %s", text)
	}
	var listed []skillSummary
	if err := json.Unmarshal([]byte(text), &listed); err != nil || len(listed) != 1 || len(listed[0].Files) != 3 {
		t.Fatalf("unexpected list_skills: %s", text)
	}

	// 4. get_skill (metadata + specific text file + specific binary file)
	text, isErr = call("get_skill", map[string]any{"name": "demo-skill"})
	if isErr || !strings.Contains(text, "Do demo things.") || !strings.Contains(text, "assets/logo.png") {
		t.Fatalf("get_skill failed: isErr=%v text=%s", isErr, text)
	}
	text, isErr = call("get_skill", map[string]any{"name": "demo-skill", "file": "templates/extra.txt"})
	if isErr || !strings.Contains(text, "from disk") {
		t.Fatalf("get_skill text file failed: isErr=%v text=%s", isErr, text)
	}
	text, isErr = call("get_skill", map[string]any{"name": "demo-skill", "file": "assets/logo.png"})
	if isErr || !strings.Contains(text, `"binary":true`) || !strings.Contains(text, `"size":6`) {
		t.Fatalf("get_skill binary file failed: isErr=%v text=%s", isErr, text)
	}

	// 5. skill_delete_file
	if text, isErr = call("skill_delete_file", map[string]any{"skill": "demo-skill", "path": "templates/extra.txt"}); isErr {
		t.Fatalf("skill_delete_file failed: %s", text)
	}

	// 6. set_skill_enabled
	if text, isErr = call("set_skill_enabled", map[string]any{"skill": "demo-skill", "enabled": false}); isErr {
		t.Fatalf("set_skill_enabled failed: %s", text)
	}

	// 7. import_skill
	importDir := filepath.Join(dir, "imported-skill")
	if err := os.MkdirAll(filepath.Join(importDir, "scripts"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(importDir, "SKILL.md"), []byte("---\nname: imported-skill\ndescription: \"From dir\"\n---\n\nHello.\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(importDir, "scripts", "ok.sh"), []byte("#!/bin/sh\necho ok\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if text, isErr = call("import_skill", map[string]any{"path": importDir}); isErr || !strings.Contains(text, "imported-skill") {
		t.Fatalf("import_skill failed: isErr=%v text=%s", isErr, text)
	}

	// 8. delete_skill
	if text, isErr = call("delete_skill", map[string]any{"skill": "demo-skill"}); isErr || !strings.Contains(text, `"archived":true`) {
		t.Fatalf("delete_skill failed: isErr=%v text=%s", isErr, text)
	}
}
