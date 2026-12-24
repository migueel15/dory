package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/runtime"
)

func TestLightMessagesRules(t *testing.T) {
	longUTF8 := strings.Repeat("á", 350)
	longCmd := strings.Repeat("ñ", 350)
	input := []harness.Message{
		{ID: "user1", Role: "user", Text: "hello"},
		{
			ID:     "changes1",
			Role:   "changes",
			Status: "completed",
			Tool: &harness.ToolCall{
				Kind:  "edit",
				Files: []harness.FileEdit{{Path: "a.go", Change: "update", Added: 2, Removed: 1, Diff: "@@ -1 +1 @@\n-a\n+b"}},
			},
		},
		{
			ID:     "changes-empty",
			Role:   "changes",
			Status: "completed",
			Tool:   &harness.ToolCall{Kind: "edit", Files: []harness.FileEdit{{Path: "b.go", Added: 1}}},
		},
		{ID: "streaming1", Role: "tool", Status: "completed", Streaming: true, Text: "out", Tool: &harness.ToolCall{Kind: "command", Command: "ls"}},
		{ID: "failed1", Role: "tool", Status: "failed", Text: "boom", Tool: &harness.ToolCall{Kind: "command", Command: "ls"}},
		{ID: "running1", Role: "tool", Status: "running", Text: "out", Tool: &harness.ToolCall{Kind: "command", Command: "ls"}},
		{ID: "empty-status", Role: "tool", Status: "", Text: "out", Tool: &harness.ToolCall{Kind: "command", Command: "ls"}},
		{ID: "todo1", Role: "tool", Status: "completed", Text: "out", Tool: &harness.ToolCall{Kind: "todo"}},
		{ID: "plan1", Role: "tool", Status: "completed", Text: "out", Tool: &harness.ToolCall{Kind: "plan"}},
		{ID: "question1", Role: "tool", Status: "completed", Text: "out", Tool: &harness.ToolCall{Kind: "question"}},
		{ID: "ask1", Role: "tool", Status: "completed", Text: "out", Tool: &harness.ToolCall{Kind: "mcp", Tool: "ask_user", Input: "{}"}},
		{ID: "ask2", Role: "tool", Status: "completed", Text: "out", Tool: &harness.ToolCall{Kind: "mcp", Name: "mcp__dory__ask_user_async", Input: "{}"}},
		{ID: "art1", Role: "tool", Status: "completed", Text: "out", Tool: &harness.ToolCall{Kind: "mcp", Tool: "artifact_create", Input: "{}"}},
		{ID: "art2", Role: "tool", Status: "completed", Text: "out", Title: "dory_artifact_edit"},
		{ID: "html1", Role: "tool", Status: "completed", Text: `{"html_render":{"attachment_id":"a1"}}`, Tool: &harness.ToolCall{Kind: "mcp", Name: "render_html"}},
		{ID: "img1", Role: "tool", Status: "completed", Detail: `{"image_render":{"attachment_id":"i1"}}`, Tool: &harness.ToolCall{Kind: "mcp", Name: "show_image"}},
		{ID: "vid1", Role: "tool", Status: "completed", Text: `{"video_render":{"attachment_id":"v1"}}`, Tool: &harness.ToolCall{Kind: "mcp", Name: "show_video"}},
		{ID: "vid-saved", Role: "tool", Status: "completed", Text: `{"status":"saved","path":"/tmp/a.webm"}`, Tool: &harness.ToolCall{Kind: "mcp", Name: "browser_record_stop"}},
		{ID: "search1", Role: "tool", Status: "completed", Text: "a.go:1\nb.go:2", Detail: "drop", Tool: &harness.ToolCall{Kind: "search", Pattern: "foo", Input: `{"q":"foo"}`}},
		{ID: "cmd1", Role: "tool", Status: "completed", Text: "huge output", Detail: "drop", Tool: &harness.ToolCall{Kind: "command", Command: longCmd, Name: longUTF8}},
		{ID: "cmd-detail", Role: "tool", Status: "completed", Text: "out", Detail: longUTF8, Tool: &harness.ToolCall{Kind: "command"}},
		{ID: "legacy1", Role: "tool", Status: "completed", Text: "out", Detail: longUTF8},
		{ID: "noop1", Role: "tool", Status: "completed", Tool: &harness.ToolCall{Kind: "command", Command: "ls"}},
	}

	got := lightMessages(input)
	byID := map[string]harness.Message{}
	for _, m := range got {
		byID[m.ID] = m
	}

	// Input must not be mutated.
	if input[1].Tool.Files[0].Diff == "" || input[1].Trimmed {
		t.Fatal("input changes message was mutated")
	}
	if input[19].Text != "huge output" || input[19].Trimmed {
		t.Fatal("input tool message was mutated")
	}

	// Changes message removes diff and keeps counts.
	if m := byID["changes1"]; !m.Trimmed || m.Tool.Files[0].Diff != "" || m.Tool.Files[0].Added != 2 || m.Tool.Files[0].Removed != 1 {
		t.Fatalf("changes1 unexpected: %+v", m)
	}
	if m := byID["changes-empty"]; m.Trimmed {
		t.Fatalf("changes-empty should not be marked trimmed")
	}

	// Whole messages stay untouched.
	for _, id := range []string{"user1", "streaming1", "failed1", "running1", "empty-status", "todo1", "plan1", "question1", "ask1", "ask2", "art1", "art2", "html1", "img1", "vid1", "noop1"} {
		if byID[id].Trimmed {
			t.Errorf("%s should not be trimmed", id)
		}
	}
	if m := byID["vid-saved"]; !m.Trimmed || m.Text != "" {
		t.Errorf("browser_record_stop without video_render should trim like a normal step: %+v", m)
	}

	// Search keeps text, drops detail and input.
	if m := byID["search1"]; !m.Trimmed || m.Text != "a.go:1\nb.go:2" || m.Detail != "" || m.Tool.Input != "" {
		t.Fatalf("search1 unexpected: %+v", m)
	}

	// Command clips command and name by runes without splitting UTF-8.
	cmd := byID["cmd1"]
	if !cmd.Trimmed || cmd.Text != "" || cmd.Detail != "" {
		t.Fatalf("cmd1 unexpected: %+v", cmd)
	}
	if !utf8.ValidString(cmd.Tool.Command) || utf8.RuneCountInString(cmd.Tool.Command) != 300 {
		t.Fatalf("cmd1 command rune count = %d, valid = %v", utf8.RuneCountInString(cmd.Tool.Command), utf8.ValidString(cmd.Tool.Command))
	}
	if !utf8.ValidString(cmd.Tool.Name) || utf8.RuneCountInString(cmd.Tool.Name) != 300 {
		t.Fatalf("cmd1 name rune count = %d, valid = %v", utf8.RuneCountInString(cmd.Tool.Name), utf8.ValidString(cmd.Tool.Name))
	}

	// Command without tool.command keeps clipped detail.
	if m := byID["cmd-detail"]; !m.Trimmed || !utf8.ValidString(m.Detail) || utf8.RuneCountInString(m.Detail) != 300 {
		t.Fatalf("cmd-detail unexpected: %+v", m)
	}

	// Legacy tool without Tool keeps clipped detail.
	if m := byID["legacy1"]; !m.Trimmed || m.Text != "" || !utf8.ValidString(m.Detail) || utf8.RuneCountInString(m.Detail) != 300 {
		t.Fatalf("legacy1 unexpected: %+v", m)
	}
}

func TestThreadLightAndMessagesByIDHandlers(t *testing.T) {
	ctx := context.Background()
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
	state := nodestate.New(db)
	srv := &Server{Store: store, Node: Node{ID: log.Node()}, Settings: NewSettingsStore(state, Settings{})}
	srv.Runtime = runtime.NewManager(db, store, log.Node(), dir, state, nil)
	mux := http.NewServeMux()
	srv.mountThreads(mux)

	thread1, err := store.Threads().Create(ctx, data.Thread{NodeID: srv.Node.ID, Provider: "fake", Title: "t1"})
	if err != nil {
		t.Fatal(err)
	}
	thread2, err := store.Threads().Create(ctx, data.Thread{NodeID: srv.Node.ID, Provider: "fake", Title: "t2"})
	if err != nil {
		t.Fatal(err)
	}

	insert := func(threadID, id, role, text, status string, tool *harness.ToolCall, seq int) {
		t.Helper()
		var toolRaw string
		if tool != nil {
			b, _ := json.Marshal(tool)
			toolRaw = string(b)
		}
		_, err := db.ExecContext(ctx, `INSERT INTO thread_messages (id, thread_id, run_id, role, text, title, detail, status, streaming, created_at, updated_at, tool, sender_thread_id, code, params, seq)
			VALUES (?, ?, '', ?, ?, '', '', ?, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', ?, '', '', '', ?)`, id, threadID, role, text, status, toolRaw, seq)
		if err != nil {
			t.Fatal(err)
		}
	}

	insert(thread1.ID, "m1", "user", "hi", "", nil, 1)
	insert(thread1.ID, "m2", "tool", "full output", "completed", &harness.ToolCall{Kind: "command", Command: "echo hi"}, 2)
	insert(thread1.ID, "m3", "changes", "", "completed", &harness.ToolCall{Kind: "edit", Files: []harness.FileEdit{{Path: "x.go", Added: 1, Diff: "@@ -1 +1 @@\n+x"}}}, 3)
	insert(thread2.ID, "other-m", "tool", "secret", "completed", &harness.ToolCall{Kind: "command", Command: "ls"}, 4)

	// Full view keeps everything.
	req := httptest.NewRequest(http.MethodGet, "/api/threads/"+thread1.ID, nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("full view status = %d: %s", rec.Code, rec.Body.String())
	}
	var full ThreadView
	if err := json.Unmarshal(rec.Body.Bytes(), &full); err != nil {
		t.Fatal(err)
	}
	if full.Messages[1].Text != "full output" || full.Messages[1].Trimmed {
		t.Fatalf("full view trimmed m2: %+v", full.Messages[1])
	}

	// Light view trims m2 and m3.
	req = httptest.NewRequest(http.MethodGet, "/api/threads/"+thread1.ID+"?view=light", nil)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("light view status = %d: %s", rec.Code, rec.Body.String())
	}
	var light ThreadView
	if err := json.Unmarshal(rec.Body.Bytes(), &light); err != nil {
		t.Fatal(err)
	}
	if !light.Messages[1].Trimmed || light.Messages[1].Text != "" {
		t.Fatalf("light view did not trim m2: %+v", light.Messages[1])
	}
	if !light.Messages[2].Trimmed || light.Messages[2].Tool.Files[0].Diff != "" {
		t.Fatalf("light view did not trim m3: %+v", light.Messages[2])
	}

	// Messages endpoint returns whole messages in conversation order, ignoring unknown and other-thread IDs.
	q := url.Values{"id": {"m3", "other-m", "missing", "m2"}}
	req = httptest.NewRequest(http.MethodGet, "/api/threads/"+thread1.ID+"/messages?"+q.Encode(), nil)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("messages status = %d: %s", rec.Code, rec.Body.String())
	}
	var msgs []harness.Message
	if err := json.Unmarshal(rec.Body.Bytes(), &msgs); err != nil {
		t.Fatal(err)
	}
	if len(msgs) != 2 || msgs[0].ID != "m2" || msgs[0].Text != "full output" || msgs[1].ID != "m3" || msgs[1].Tool.Files[0].Diff == "" {
		t.Fatalf("unexpected messages: %+v", msgs)
	}

	// Reject 0 IDs.
	req = httptest.NewRequest(http.MethodGet, "/api/threads/"+thread1.ID+"/messages", nil)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("0 ids status = %d, want 400", rec.Code)
	}

	// Reject >200 IDs.
	many := url.Values{}
	for i := 0; i < 201; i++ {
		many.Add("id", "m"+strconv.Itoa(i))
	}
	req = httptest.NewRequest(http.MethodGet, "/api/threads/"+thread1.ID+"/messages?"+many.Encode(), nil)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("201 ids status = %d, want 400", rec.Code)
	}
}
