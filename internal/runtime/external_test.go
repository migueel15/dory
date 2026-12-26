package runtime

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/migueel15/dory/internal/harness/claude"
	"github.com/migueel15/dory/internal/harness/codex"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/data"
)

func TestExternalMessagesKeepDoryContext(t *testing.T) {
	prompt := "<dory-context kind=\"plan\" task=\"t1\">\nContexto para el agente\n</dory-context>\n\nPetición completa del usuario"
	for _, provider := range []string{"codex", "claude", "claude-block"} {
		t.Run(provider, func(t *testing.T) {
			var record any
			switch provider {
			case "codex":
				record = map[string]any{"type": "response_item", "payload": map[string]any{"type": "message", "id": "u1", "role": "user", "content": []any{map[string]any{"text": prompt}}}}
			case "claude":
				record = map[string]any{"type": "user", "uuid": "u1", "message": map[string]any{"content": prompt}}
			default:
				record = map[string]any{"type": "user", "uuid": "u1", "message": map[string]any{"content": []any{map[string]any{"type": "text", "text": prompt}}}}
			}
			line, err := json.Marshal(record)
			if err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(t.TempDir(), "session.jsonl")
			if err := os.WriteFile(path, line, 0o600); err != nil {
				t.Fatal(err)
			}
			kind := provider
			if kind == "claude-block" {
				kind = "claude"
			}
			var d interface {
				Read(context.Context, External) ([]Message, error)
			} = claude.Claude{}
			if kind == "codex" {
				d = codex.Codex{}
			}
			messages, err := d.Read(context.Background(), External{Provider: kind, Path: path})
			if err != nil || len(messages) != 1 || messages[0].Text != prompt {
				t.Fatalf("messages = %+v, error = %v", messages, err)
			}
		})
	}
}

func TestExternalSessions(t *testing.T) {
	home := t.TempDir()
	claudeDir := filepath.Join(home, ".claude", "projects", "-repo")
	codexDir := filepath.Join(home, ".codex", "sessions", "2026", "11", "16")
	os.MkdirAll(claudeDir, 0o755)
	os.MkdirAll(codexDir, 0o755)
	os.WriteFile(filepath.Join(claudeDir, "s1.jsonl"), []byte(`{"type":"user","uuid":"u1","sessionId":"s1","cwd":"/repo","gitBranch":"main","timestamp":"2026-11-16T00:00:00Z","message":{"content":"Arregla el login"}}
{"type":"assistant","uuid":"a1","sessionId":"s1","timestamp":"2026-11-16T00:00:01Z","message":{"content":[{"type":"thinking","thinking":"Miro"},{"type":"text","text":"Voy"},{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls"}}]}}
{"type":"user","uuid":"u2","sessionId":"s1","timestamp":"2026-11-16T00:00:02Z","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"a.go"}]}}
{"type":"custom-title","customTitle":"Login roto","sessionId":"s1"}
`), 0o644)
	os.WriteFile(filepath.Join(codexDir, "rollout-x.jsonl"), []byte(`{"timestamp":"2026-11-16T01:00:00Z","type":"session_meta","payload":{"session_id":"c1","cwd":"/repo2"}}
{"timestamp":"2026-11-16T01:00:01Z","type":"response_item","payload":{"type":"message","id":"m0","role":"user","content":[{"type":"input_text","text":"# AGENTS.md instructions"}]}}
{"timestamp":"2026-11-16T01:00:02Z","type":"response_item","payload":{"type":"message","id":"m1","role":"user","content":[{"type":"input_text","text":"Hola codex"}]}}
{"timestamp":"2026-11-16T01:00:03Z","type":"response_item","payload":{"type":"function_call","name":"exec","arguments":"{\"command\":\"ls\"}","call_id":"k1"}}
{"timestamp":"2026-11-16T01:00:04Z","type":"response_item","payload":{"type":"function_call_output","call_id":"k1","output":"b.go"}}
{"timestamp":"2026-11-16T01:00:05Z","type":"response_item","payload":{"type":"message","id":"m2","role":"assistant","content":[{"type":"output_text","text":"hola\n\n<oai-mem-citation>\n<citation_entries>referencia</citation_entries>\n</oai-mem-citation>"}]}}
`), 0o644)
	list := append((claude.Claude{}).List(context.Background(), Paths{Home: home}), (codex.Codex{}).List(context.Background(), Paths{Home: home})...)
	if len(list) != 2 {
		t.Fatalf("sessions %+v", list)
	}
	byProvider := map[string]External{}
	for _, e := range list {
		byProvider[e.Provider] = e
	}
	if c := byProvider["claude"]; c.ID != "s1" || c.Title != "Login roto" || c.Dir != "/repo" || c.Branch != "main" {
		t.Fatalf("claude %+v", c)
	}
	if c := byProvider["codex"]; c.ID != "c1" || c.Title != "Hola codex" || c.Dir != "/repo2" {
		t.Fatalf("codex %+v", c)
	}
	msgs, _ := (claude.Claude{}).Read(context.Background(), byProvider["claude"])
	if len(msgs) != 4 || msgs[3].Role != "tool" || msgs[3].Text != "a.go" || msgs[3].Detail != "ls" {
		t.Fatalf("claude messages %+v", msgs)
	}
	msgs, _ = (codex.Codex{}).Read(context.Background(), byProvider["codex"])
	if len(msgs) != 3 || msgs[0].Text != "Hola codex" || msgs[1].Text != "b.go" || msgs[2].Text != "hola\n\n" {
		t.Fatalf("codex messages %+v", msgs)
	}
}

func appendSession(t *testing.T, path, text string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.WriteString(text)
	if closeErr := f.Close(); closeErr != nil {
		t.Fatal(closeErr)
	}
	if err != nil {
		t.Fatal(err)
	}
}

func waitForImportedItem(t *testing.T, ctx context.Context, updates <-chan ThreadEvent) {
	t.Helper()
	for {
		select {
		case <-ctx.Done():
			t.Fatal("terminal turn never reached Dory")
		case event, ok := <-updates:
			if !ok {
				t.Fatal("subscription closed")
			}
			if event.Type == EventItemCompleted {
				return
			}
		}
	}
}

func TestFollowPicksUpTerminalTurns(t *testing.T) {
	defer func(old time.Duration) { followInterval = old }(followInterval)
	followInterval = 20 * time.Millisecond
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	m, _ := manager(t)
	m.registry.Register(claude.Claude{})
	home := t.TempDir()
	dir := filepath.Join(home, ".claude", "projects", "-repo")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "s9.jsonl")
	if err := os.WriteFile(file, []byte(`{"type":"user","uuid":"u1","sessionId":"s9","cwd":"/repo","timestamp":"2026-11-16T00:00:00Z","message":{"content":"Primera"}}
`), 0o644); err != nil {
		t.Fatal(err)
	}
	e, err := m.FindExternal(ctx, Paths{Home: home}, "claude", "s9")
	if err != nil {
		t.Fatal(err)
	}
	th, err := m.RegisterExternal(ctx, data.Thread{ID: data.NewThreadID(), NodeID: m.node, Provider: e.Provider, Title: e.Title, Branch: e.Branch}, e)
	if err != nil {
		t.Fatal(err)
	}
	updates, _, stop := m.SubscribeEvents(th.ID)
	defer stop()
	// The first import proves Follow has recorded the file before the next edit.
	done := make(chan struct{})
	go func() { defer close(done); m.Follow(ctx, Paths{Home: home}) }()
	defer func() { cancel(); <-done }()
	modified := time.Now().Add(time.Minute)
	for i, text := range []string{"Segunda", "Desde la terminal"} {
		line := fmt.Sprintf(`{"type":"user","uuid":"u%d","sessionId":"s9","timestamp":"2026-11-16T00:0%d:00Z","message":{"content":"%s"}}`, i+2, i+1, text)
		appendSession(t, file, line+"\n")
		modified = modified.Add(time.Second)
		if err := os.Chtimes(file, modified, modified); err != nil {
			t.Fatal(err)
		}
		waitForImportedItem(t, ctx, updates)
		msgs, err := m.Messages(ctx, th.ID)
		if err != nil || len(msgs) != i+2 || msgs[i+1].Text != text {
			t.Fatalf("messages: %+v, err = %v", msgs, err)
		}
	}
	if got := m.EventSeq(ctx, th.ID); got < 3 {
		t.Fatalf("seq = %d", got)
	}
}

// A live turn stores its items under its own ids and its text under the time
// of the first fragment; the harness file has them under its ids and the time
// the block ended. Following the file after the turn must not add them again.
func TestImportAfterLiveTurnAddsNoDuplicates(t *testing.T) {
	files := map[string]string{
		"claude": `{"type":"user","uuid":"u1","sessionId":"s1","timestamp":"2026-11-16T00:00:00.500Z","message":{"content":"Hola"}}
{"type":"assistant","uuid":"a1","sessionId":"s1","timestamp":"2026-11-16T00:00:05Z","message":{"id":"msg_1","content":[{"type":"text","text":"Respuesta final"}]}}
`,
		"codex": `{"timestamp":"2026-11-16T00:00:00.500Z","type":"response_item","payload":{"type":"message","id":"m1","role":"user","content":[{"type":"input_text","text":"Hola"}]}}
{"timestamp":"2026-11-16T00:00:05Z","type":"response_item","payload":{"type":"message","id":"m2","role":"assistant","content":[{"type":"output_text","text":"Respuesta final"}]}}
`,
	}
	later := map[string]string{
		"claude": `{"type":"user","uuid":"u2","sessionId":"s1","timestamp":"2099-01-01T00:00:00Z","message":{"content":"Desde la terminal"}}` + "\n",
		"codex":  `{"timestamp":"2099-01-01T00:00:00Z","type":"response_item","payload":{"type":"message","id":"m3","role":"user","content":[{"type":"input_text","text":"Desde la terminal"}]}}` + "\n",
	}
	for provider, content := range files {
		t.Run(provider, func(t *testing.T) {
			ctx := context.Background()
			m, _ := manager(t)
			m.registry.Register(claude.Claude{})
			m.registry.Register(codex.Codex{})
			path := filepath.Join(t.TempDir(), "s1.jsonl")
			if err := os.WriteFile(path, nil, 0o600); err != nil {
				t.Fatal(err)
			}
			e := External{Provider: provider, ID: "s1", Path: path}
			th, err := m.RegisterExternal(ctx, data.Thread{ID: data.NewThreadID(), NodeID: m.node, Provider: provider}, e)
			if err != nil {
				t.Fatal(err)
			}
			before, _ := m.Messages(ctx, th.ID)
			// The live turn: its own ids, the text under its first fragment.
			m.save(ctx, Message{ID: "run1:user", ThreadID: th.ID, RunID: "run1", Role: "user", Text: "Hola", CreatedAt: "2026-11-16T00:00:00Z"})
			m.save(ctx, Message{ID: "msg_live:0", ThreadID: th.ID, RunID: "run1", Role: "assistant", Text: "Respuesta final", CreatedAt: "2026-11-16T00:00:01Z"})
			m.emitJSON(ctx, th.ID, EventTurnEnded, map[string]any{"run_id": "run1", "reason": "completed"})
			if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := m.importExternal(ctx, th.ID, e); err != nil {
				t.Fatal(err)
			}
			if msgs, _ := m.Messages(ctx, th.ID); len(msgs) != len(before)+2 {
				t.Fatalf("messages after the live turn = %d, want %d: %+v", len(msgs), len(before)+2, msgs)
			}
			// What the terminal adds after the turn still comes in.
			appendSession(t, path, later[provider])
			if err := m.importExternal(ctx, th.ID, e); err != nil {
				t.Fatal(err)
			}
			msgs, _ := m.Messages(ctx, th.ID)
			if len(msgs) != len(before)+3 || msgs[len(msgs)-1].Text != "Desde la terminal" {
				t.Fatalf("messages after the terminal turn = %+v", msgs)
			}
		})
	}
}

func TestIsolatedNodeLeavesOutExternalSessions(t *testing.T) {
	home := t.TempDir()
	dir := filepath.Join(home, ".claude", "projects", "-repo")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	line := `{"type":"user","uuid":"u1","sessionId":"s1","cwd":"/repo","timestamp":"2026-11-16T00:00:00Z","message":{"content":"Hola"}}` + "\n"
	if err := os.WriteFile(filepath.Join(dir, "s1.jsonl"), []byte(line), 0o600); err != nil {
		t.Fatal(err)
	}
	m := NewManager(nil, nil, "n", t.TempDir(), testNodeState(t), nil, claude.Claude{Bin: "x"})
	if list := m.ListExternal(t.Context(), Paths{Home: home}); len(list) != 1 {
		t.Fatalf("sessions = %+v, want one", list)
	}
	m.ProvidersLocked = true
	if list := m.ListExternal(t.Context(), Paths{Home: home}); len(list) != 0 {
		t.Fatalf("isolated sessions = %+v, want none", list)
	}
	if _, err := m.FindExternal(t.Context(), Paths{Home: home}, "claude", "s1"); err == nil {
		t.Fatal("an isolated node found an external session")
	}
}
