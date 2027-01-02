package acp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/migueel15/dory/internal/harness"
)

// fakeAgent is an ACP server in a goroutine, spoken to through io.Pipe.
type fakeAgent struct {
	out        *json.Encoder
	prompt     rpcFrame
	cancelTurn context.CancelFunc
	permission string
	cancelled  bool
	conn       *conn
}

func newFakeAgent(t *testing.T, ctx context.Context, cancelTurn context.CancelFunc) *fakeAgent {
	t.Helper()
	toClient, agentOut := io.Pipe()
	agentIn, toAgent := io.Pipe()
	ctx, cancel := context.WithCancel(ctx)
	a := &fakeAgent{out: json.NewEncoder(agentOut), cancelTurn: cancelTurn}
	a.conn = newConn(ctx, cancel, "Fake", toAgent, toClient, func() error { return nil })
	go func() {
		defer agentOut.Close()
		scan := bufio.NewScanner(agentIn)
		scan.Buffer(make([]byte, 64<<10), 4<<20)
		for scan.Scan() {
			var f rpcFrame
			if json.Unmarshal(scan.Bytes(), &f) != nil {
				continue
			}
			a.serve(f)
		}
	}()
	t.Cleanup(func() { cancel(); toAgent.Close(); agentIn.Close() })
	return a
}

func (a *fakeAgent) send(v params) {
	v["jsonrpc"] = "2.0"
	_ = a.out.Encode(v)
}

func (a *fakeAgent) result(f rpcFrame, result any) { a.send(params{"id": f.ID, "result": result}) }

func (a *fakeAgent) update(session string, u params) {
	a.send(params{"method": "session/update", "params": params{"sessionId": session, "update": u}})
}

func (a *fakeAgent) serve(f rpcFrame) {
	switch f.Method {
	case "initialize":
		a.result(f, params{"protocolVersion": 1, "agentInfo": params{"name": "fake"}, "agentCapabilities": params{"loadSession": true}})
	case "session/new":
		a.result(f, params{"sessionId": "s1", "configOptions": []any{}})
	case "session/prompt":
		a.prompt = f
		a.update("s1", params{"sessionUpdate": "agent_message_chunk", "content": params{"type": "text", "text": "Hel"}})
		a.update("s1", params{"sessionUpdate": "agent_message_chunk", "content": params{"type": "text", "text": "lo"}})
		a.update("s1", params{"sessionUpdate": "tool_call", "toolCallId": "t1", "kind": "execute", "title": "ls", "status": "in_progress", "rawInput": params{"command": "ls"}})
		a.update("s1", params{"sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed", "rawOutput": "a.txt"})
		a.send(params{"id": 99, "method": "session/request_permission", "params": params{"sessionId": "s1",
			"toolCall": params{"toolCallId": "t2", "kind": "execute", "title": "rm"},
			"options":  []params{{"kind": "reject_once", "optionId": "no", "name": "No"}, {"kind": "allow_once", "optionId": "yes", "name": "Yes"}}}})
	case "":
		if string(f.ID) != "99" {
			return
		}
		a.permission = string(f.Result)
		if a.cancelTurn != nil {
			// The client has processed the prompt and answered the permission request.
			a.cancelTurn()
			return
		}
		a.result(a.prompt, params{"stopReason": "end_turn"})
	case "session/cancel":
		a.cancelled = true
		a.result(a.prompt, params{"stopReason": "cancelled"})
	}
}

func runFakeTurn(s *session) ([]harness.Message, error) {
	d := &driver{p: Profile{ID: "fake", Name: "Fake"}}
	done := make(chan error, 1)
	go func() {
		done <- d.run(s)
		close(s.events)
	}()
	var log transcript
	for e := range s.events {
		log.apply(e)
	}
	return log.messages, <-done
}

func TestLightweightDropsInstructions(t *testing.T) {
	d := &driver{p: Profile{ID: "fake", Name: "Fake"}}
	turn := harness.Turn{Lightweight: true, Text: "hola", Instructions: "instrucciones largas"}
	if got := d.promptText(Initialize{}, turn); got != "hola" {
		t.Fatalf("lightweight prompt = %q, want bare text", got)
	}
}

func TestFakeServerTurn(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	for _, full := range []bool{true, false} {
		a := newFakeAgent(t, ctx, nil)
		s := newSession(ctx, a.conn, harness.Turn{RunID: "r", Dir: t.TempDir(), Text: "hi", FullAccess: full}, "fake-default")
		messages, err := runFakeTurn(s)
		if err != nil {
			t.Fatal(err)
		}
		var text string
		var tool harness.Message
		for _, m := range messages {
			switch {
			case m.Role == "assistant" && !m.Streaming:
				text = m.Text
			case m.Role == "tool":
				tool = m
			}
		}
		if text != "Hello" {
			t.Errorf("assistant text %q", text)
		}
		if tool.Tool == nil || tool.Tool.Kind != "command" || tool.Tool.Command != "ls" || tool.Status != "completed" || tool.Detail != "a.txt" {
			t.Errorf("tool message %+v %+v", tool, tool.Tool)
		}
		want := `"optionId":"no"`
		if full {
			want = `"optionId":"yes"`
		}
		if !strings.Contains(a.permission, want) {
			t.Errorf("full=%v: permission answer %s, want %s", full, a.permission, want)
		}
	}
}

func TestFakeServerCancel(t *testing.T) {
	ctx, stop := context.WithTimeout(t.Context(), 10*time.Second)
	defer stop()
	turn, cancel := context.WithCancel(ctx)
	defer cancel()
	a := newFakeAgent(t, ctx, cancel)
	s := newSession(turn, a.conn, harness.Turn{RunID: "r", Dir: t.TempDir(), Text: "hi", FullAccess: true}, "fake-default")
	if _, err := runFakeTurn(s); !errors.Is(err, context.Canceled) {
		t.Fatalf("prompt error = %v, want context.Canceled", err)
	}
	if !a.cancelled {
		t.Fatal("the agent did not receive session/cancel")
	}
	if a.conn.unusable() {
		t.Fatal("the agent acknowledged cancellation, the session should be reusable")
	}
}

func TestCancelWhileAgentIsNotReading(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		reader, writer := io.Pipe()
		defer reader.Close()
		c := &conn{in: writer, frames: make(chan rpcFrame)}
		ctx, cancel := context.WithCancel(t.Context())
		done := make(chan error, 1)
		go func() { done <- c.call(ctx, "session/prompt", params{}, nil, nil) }()
		synctest.Wait() // the prompt write is blocked
		cancel()
		if err := <-done; !errors.Is(err, context.Canceled) || !c.unusable() {
			t.Fatalf("blocked prompt: err = %v, unusable = %v", err, c.unusable())
		}
	})
}

func TestCancelDeadlineIncludesWritingNotification(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		reader, writer := io.Pipe()
		defer reader.Close()
		c := &conn{in: writer, frames: make(chan rpcFrame)}
		start := time.Now()
		if c.cancelPrompt("s1", 1) || !c.unusable() {
			t.Fatal("blocked cancellation left the connection reusable")
		}
		if elapsed := time.Since(start); elapsed != 10*time.Second {
			t.Fatalf("cancellation took %v", elapsed)
		}
	})
}

func TestExitWithInheritedOutputKeepsFinalReply(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		out, inherited := io.Pipe()
		defer inherited.Close()
		exited := errors.New("agent exited")
		c := processConn(ctx, cancel, "Fake", &fixtureInput{}, out, func() error { return exited })
		// The agent has exited, but its final reply is still in transit
		// and another process holds the write end open.
		if err := json.NewEncoder(inherited).Encode(params{"id": 1, "result": params{}}); err != nil {
			t.Fatal(err)
		}
		<-c.done
		if reply := <-c.frames; string(reply.ID) != "1" || !errors.Is(c.err, exited) {
			t.Fatalf("final reply %s, error %v", reply.ID, c.err)
		}
	})
}

func TestClosedOutputDoesNotWaitForeverForProcess(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		c := newConn(ctx, cancel, "Fake", &fixtureInput{}, strings.NewReader(""), func() error {
			<-ctx.Done()
			return ctx.Err()
		})
		<-c.done
		if !c.unusable() || !errors.Is(c.err, context.Canceled) {
			t.Fatalf("closed output: %v", c.err)
		}
	})
}

func TestPermissionHonorsToolPolicy(t *testing.T) {
	for _, tt := range []struct {
		name  string
		tools harness.ToolPolicy
		kind  string
		full  bool
		allow bool
	}{
		{"edit denied", harness.ToolPolicy{NoEdit: true}, "edit", true, false},
		{"execute denied", harness.ToolPolicy{NoShell: true}, "execute", true, false},
		{"other tool allowed", harness.ToolPolicy{NoEdit: true}, "execute", true, true},
		{"chat web search allowed without full access", harness.ToolPolicy{NoShell: true, NoEdit: true}, "fetch", false, true},
		{"chat file edit still denied", harness.ToolPolicy{NoShell: true, NoEdit: true}, "edit", false, false},
		{"captain web fetch denied even with full access", harness.ToolPolicy{NoShell: true, NoEdit: true, NoWeb: true, MCPOnly: true}, "fetch", true, false},
		{"captain web search denied even with full access", harness.ToolPolicy{NoShell: true, NoEdit: true, NoWeb: true, MCPOnly: true}, "search", true, false},
		{"captain read denied even with full access", harness.ToolPolicy{NoShell: true, NoEdit: true, NoWeb: true, MCPOnly: true}, "read", true, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			in := &fixtureInput{}
			c := &conn{name: "Fake", in: in, frames: make(chan rpcFrame, 1)}
			s := newSession(t.Context(), c, harness.Turn{RunID: "r", Dir: t.TempDir(), FullAccess: tt.full, Tools: tt.tools}, "fake-default")
			s.live, s.id = true, "s1"
			params := `{"sessionId":"s1","toolCall":{"toolCallId":"t1","kind":"` + tt.kind + `"},` +
				`"options":[{"kind":"allow_once","optionId":"yes","name":"Yes"},{"kind":"reject_once","optionId":"no","name":"No"}]}`
			if err := s.permission(rpcFrame{ID: json.RawMessage("9"), Params: json.RawMessage(params)}); err != nil {
				t.Fatal(err)
			}
			out := in.String()
			if tt.allow && !strings.Contains(out, `"optionId":"yes"`) {
				t.Fatalf("allowed %s was rejected: %s", tt.kind, out)
			}
			if !tt.allow && !strings.Contains(out, `"optionId":"no"`) {
				t.Fatalf("%s was not rejected: %s", tt.kind, out)
			}
		})
	}
}

type fixtureInput struct{ bytes.Buffer }

func (*fixtureInput) Close() error { return nil }

func feed(t *testing.T, c *conn, name string) {
	t.Helper()
	f, err := os.Open(filepath.Join("testdata", name+".jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	scan := bufio.NewScanner(f)
	for scan.Scan() {
		var frame rpcFrame
		if err := json.Unmarshal(scan.Bytes(), &frame); err != nil {
			t.Fatal(err)
		}
		c.frames <- frame
	}
	if err := scan.Err(); err != nil {
		t.Fatal(err)
	}
}

func TestResumeTranscript(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	d := &driver{p: Profile{ID: "antigravity", Name: "Antigravity", Agents: []string{"Antigravity ACP Server"}, RequireLoad: true}}
	for _, full := range []bool{false, true} {
		input := &fixtureInput{}
		c := &conn{name: "Antigravity", in: input, frames: make(chan rpcFrame, 32)}
		feed(t, c, "initialize")
		for _, line := range []string{
			`{"id":2,"method":"session/update","params":{"sessionId":"saved","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"old message"}}}}`,
			`{"id":2,"result":{"configOptions":[{"id":"model","currentValue":"before"},{"id":"think","category":"thought_level","currentValue":"low"},{"id":"mode","currentValue":"plan"}]}}`,
			`{"id":3,"result":{}}`,
			`{"id":4,"result":{}}`,
			`{"id":5,"result":{}}`,
		} {
			var frame rpcFrame
			if err := json.Unmarshal([]byte(line), &frame); err != nil {
				t.Fatal(err)
			}
			c.frames <- frame
		}
		feed(t, c, "turn")
		s := newSession(ctx, c, harness.Turn{RunID: "turn", Dir: t.TempDir(), Session: "saved", Model: "after", Effort: "high", Text: "Hi", FullAccess: full, MCPURL: "http://127.0.0.1:8080/mcp?thread=one", MCPToken: "test"}, "antigravity-default")
		done := make(chan error, 1)
		go func() {
			done <- d.run(s)
			close(s.events)
		}()
		var log transcript
		var sawSession, sawEdit, sawPlan bool
		for event := range s.events {
			log.apply(event)
			switch e := event.(type) {
			case harness.SessionBound:
				sawSession = sawSession || e.ID == "saved"
			case harness.RequestOpened:
				if err := s.Respond(e.Request.ID, [][]string{{"dev"}}); err != nil {
					t.Fatal(err)
				}
			}
		}
		var last harness.Message
		for _, m := range log.messages {
			if m.Text == "old message" {
				t.Fatal("resumed history was emitted as a live turn")
			}
			last = m
			sawEdit = sawEdit || (m.Tool != nil && m.Tool.Kind == "edit" && m.Status == "completed")
			sawPlan = sawPlan || (m.Role == "plan" && strings.Contains(m.Text, "- [x] Inspect"))
		}
		if err := <-done; err != nil {
			t.Fatal(err)
		}
		if !sawSession || !sawEdit || !sawPlan || last.Text != "Hello, Dory" || last.Streaming {
			t.Fatalf("unexpected events: session %v, edit %v, plan %v, last %+v", sawSession, sawEdit, sawPlan, last)
		}
		var outbound []rpcFrame
		scan := bufio.NewScanner(input)
		for scan.Scan() {
			var frame rpcFrame
			if err := json.Unmarshal(scan.Bytes(), &frame); err != nil {
				t.Fatal(err)
			}
			outbound = append(outbound, frame)
		}
		if err := scan.Err(); err != nil {
			t.Fatal(err)
		}
		wantExecute := "no"
		if full {
			wantExecute = "yes"
		}
		if len(outbound) != 9 || outbound[1].Method != "session/load" || !bytes.Contains(outbound[1].Params, []byte("mcp-stdio")) ||
			!bytes.Contains(outbound[6].Result, []byte(`"optionId":"yes"`)) ||
			!bytes.Contains(outbound[7].Result, []byte(`"optionId":"`+wantExecute+`"`)) ||
			!bytes.Contains(outbound[8].Result, []byte(`"optionId":"b"`)) {
			t.Fatalf("unexpected RPC frames: %+v", outbound)
		}
	}
}

func TestDeclaredProfile(t *testing.T) {
	sh, err := exec.LookPath("sh")
	if err != nil {
		t.Skip(err)
	}
	d := New(Declared("mine", "", sh, []string{"--acp"}, nil, false), nil)
	if info := d.Info(); info.ID != "mine" || info.Name != "mine" || !info.Capabilities.Resume {
		t.Fatalf("info %+v", info)
	}
	if st := d.Detect(t.Context()); !st.Installed || len(st.Models) != 1 || st.Models[0].Slug != "mine-default" {
		t.Fatalf("status %+v", st)
	}
	if _, ok := d.(harness.Admin); ok {
		t.Fatal("a declared profile has no administration commands")
	}
	missing := New(Declared("gone", "Gone", "dory-no-such-agent", nil, nil, false), nil)
	if missing.Detect(t.Context()).Installed {
		t.Fatal("a missing command must not be installed")
	}
}

func TestWorktreePermissions(t *testing.T) {
	dir := t.TempDir()
	out := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "src"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name, kind string
		paths      []string
		allowed    bool
	}{
		{"nested new file", "edit", []string{filepath.Join(dir, "src", "deep", "new.go")}, true},
		{"relative", "edit", []string{filepath.Join("src", "one.go")}, true},
		{"outside", "edit", []string{filepath.Join(out, "file")}, false},
		{"mixed", "edit", []string{"ok", filepath.Join(out, "file")}, false},
		{"missing target", "edit", nil, false},
		{"parent traversal", "edit", []string{filepath.Join("..", "outside")}, false},
		{"execution", "execute", []string{"ok"}, false},
		{"deletion", "delete", []string{"ok"}, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			tool := toolCall{Kind: tt.kind}
			for _, path := range tt.paths {
				tool.Locations = append(tool.Locations, location{Path: path})
			}
			if got := worktreeEdit(dir, tool); got != tt.allowed {
				t.Fatalf("allowed=%v", got)
			}
		})
	}
	t.Run("symlink escape", func(t *testing.T) {
		link := filepath.Join(dir, "link")
		if err := os.Symlink(out, link); err != nil {
			t.Skip(err)
		}
		if worktreeEdit(dir, toolCall{Kind: "edit", Locations: []location{{Path: filepath.Join(link, "new")}}}) {
			t.Fatal("approved an edit outside the worktree through a symlink")
		}
	})
}

func TestElicitFreeFormPrefix(t *testing.T) {
	runElicit := func(t *testing.T, rawParams string, answer [][]string) ([]harness.Question, map[string]any) {
		t.Helper()
		out := &fixtureInput{}
		c := &conn{in: out, frames: make(chan rpcFrame, 1)}
		s := newSession(t.Context(), c, harness.Turn{RunID: "turn", Dir: t.TempDir()}, "antigravity-default")
		s.id = "ses-1"
		s.live = true
		done := make(chan error, 1)
		go func() {
			done <- s.elicit(rpcFrame{ID: json.RawMessage(`1`), Method: "elicitation/create", Params: json.RawMessage(rawParams)})
			close(s.events)
		}()
		var gotQuestions []harness.Question
		for event := range s.events {
			if req, ok := event.(harness.RequestOpened); ok {
				gotQuestions = req.Request.Questions
				if err := s.Respond(req.Request.ID, answer); err != nil {
					t.Fatal(err)
				}
			}
		}
		if err := <-done; err != nil {
			t.Fatal(err)
		}
		var reply struct {
			Result struct {
				Action  string         `json:"action"`
				Content map[string]any `json:"content"`
			} `json:"result"`
		}
		if err := json.Unmarshal(out.Bytes(), &reply); err != nil {
			t.Fatalf("decode reply %q: %v", out.String(), err)
		}
		if reply.Result.Action != "accept" {
			t.Fatalf("action=%q, want accept", reply.Result.Action)
		}
		return gotQuestions, reply.Result.Content
	}

	pairedSchema := `{
		"sessionId": "ses-1",
		"mode": "form",
		"message": "¿Qué quieres hacer con este error de Cohere Transcribe 2?",
		"requestedSchema": {
			"properties": {
				"q0": {
					"type": "string",
					"description": "¿Qué quieres hacer con este error de Cohere Transcribe 2?",
					"enum": ["Reintentar", "Ignorar"]
				},
				"q0_other": {
					"type": "string",
					"description": "Optional free-form answer to: ¿Qué quieres hacer con este error de Cohere Transcribe 2?"
				}
			}
		}
	}`

	t.Run("folds companion free-form field and routes custom answer", func(t *testing.T) {
		qs, content := runElicit(t, pairedSchema, [][]string{{"Probar otro modelo"}})
		if len(qs) != 1 {
			t.Fatalf("got %d questions, want 1: %+v", len(qs), qs)
		}
		if qs[0].Question != "¿Qué quieres hacer con este error de Cohere Transcribe 2?" || len(qs[0].Options) != 2 {
			t.Fatalf("unexpected question: %+v", qs[0])
		}
		if content["q0_other"] != "Probar otro modelo" || content["q0"] != nil {
			t.Fatalf("unexpected content: %+v", content)
		}
	})

	t.Run("folds companion free-form field and routes enum option", func(t *testing.T) {
		qs, content := runElicit(t, pairedSchema, [][]string{{"Reintentar"}})
		if len(qs) != 1 {
			t.Fatalf("got %d questions, want 1: %+v", len(qs), qs)
		}
		if content["q0"] != "Reintentar" || content["q0_other"] != nil {
			t.Fatalf("unexpected content: %+v", content)
		}
	})

	t.Run("folds companion free-form field of a question without options", func(t *testing.T) {
		// Antigravity sends a free question as a main field and an "Other" companion.
		free := `{
			"sessionId": "ses-1",
			"mode": "form",
			"message": "The agent has a question.",
			"requestedSchema": {
				"properties": {
					"q1": {
						"type": "string",
						"title": "¿Qué modelo tenías seleccionado?",
						"description": "¿Qué modelo tenías seleccionado?"
					},
					"q1_other": {
						"type": "string",
						"title": "Other",
						"description": "Optional free-form answer to: ¿Qué modelo tenías seleccionado?"
					}
				}
			}
		}`
		qs, content := runElicit(t, free, [][]string{{"Whisper"}})
		if len(qs) != 1 || qs[0].ID != "q1" || qs[0].Header != "" || qs[0].Question != "¿Qué modelo tenías seleccionado?" {
			t.Fatalf("unexpected questions: %+v", qs)
		}
		if content["q1"] != "Whisper" || content["q1_other"] != nil {
			t.Fatalf("unexpected content: %+v", content)
		}
	})

	t.Run("strips prefix from standalone free-form field", func(t *testing.T) {
		standalone := `{
			"sessionId": "ses-1",
			"mode": "form",
			"message": "Optional free-form answer to: ¿Qué prefieres?",
			"requestedSchema": {
				"properties": {
					"q0": {
						"type": "string",
						"description": "Optional free-form answer to: ¿Qué prefieres?"
					}
				}
			}
		}`
		qs, content := runElicit(t, standalone, [][]string{{"Lo que sea"}})
		if len(qs) != 1 || qs[0].Question != "¿Qué prefieres?" {
			t.Fatalf("unexpected questions: %+v", qs)
		}
		if content["q0"] != "Lo que sea" {
			t.Fatalf("unexpected content: %+v", content)
		}
	})
}

func TestFirstActivityTimeout(t *testing.T) {
	for _, active := range []bool{false, true} {
		synctest.Test(t, func(t *testing.T) {
			in := &fixtureInput{}
			c := &conn{in: in, frames: make(chan rpcFrame, 1)}
			s := newSession(t.Context(), c, harness.Turn{Text: "hello"}, "")
			s.lv = &liveProc{conn: c, id: "s1"}
			d := driver{p: Profile{FirstActivityTimeout: 2 * time.Minute}}
			done := make(chan error, 1)
			go func() { done <- d.run(s) }()
			synctest.Wait()
			// A settings notification alone should not disable the timer.
			c.frames <- rpcFrame{Method: "session/update", Params: json.RawMessage(`{"sessionId":"s1","update":{"sessionUpdate":"current_mode_update"}}`)}
			if active {
				c.frames <- rpcFrame{Method: "session/update", Params: json.RawMessage(`{"sessionId":"s1","update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"thinking"}}}`)}
			}
			synctest.Wait()
			time.Sleep(2*time.Minute + time.Second)
			// Either the original answer or the acknowledgement of cancel.
			c.frames <- rpcFrame{ID: json.RawMessage("1")}
			err := <-done
			if active {
				if err != nil || c.unusable() || strings.Contains(in.String(), "session/cancel") {
					t.Fatalf("active turn cancelled: %v, %s", err, in.String())
				}
			} else if !errors.Is(err, errFirstActivityTimeout) || !c.unusable() || !strings.Contains(in.String(), "session/cancel") {
				t.Fatalf("silent turn not discarded: %v, %s", err, in.String())
			}
			if strings.Count(in.String(), "session/prompt") != 1 {
				t.Fatalf("unexpected prompt count: %s", in.String())
			}
		})
	}
}
