package claude

import (
	"bytes"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/kit/goldentest"
)

type buffer struct {
	bytes.Buffer
	closed bool
}

func (b *buffer) Close() error { b.closed = true; return nil }

func TestPromptSuggestionsArgs(t *testing.T) {
	for _, enabled := range []bool{false, true} {
		args := turnArgs(harness.Turn{PromptSuggestions: enabled})
		if slices.Contains(args, "--prompt-suggestions") != enabled {
			t.Errorf("PromptSuggestions=%v, got args %v", enabled, args)
		}
	}
}

func TestDisallowedToolsArgs(t *testing.T) {
	for _, tt := range []struct {
		name  string
		tools harness.ToolPolicy
		want  string
	}{
		{"none", harness.ToolPolicy{}, ""},
		{"no shell", harness.ToolPolicy{NoShell: true}, "Bash,BashOutput,KillShell"},
		{"no edit", harness.ToolPolicy{NoEdit: true}, "Edit,Write,MultiEdit,NotebookEdit"},
		{"chat", harness.ToolPolicy{NoShell: true, NoEdit: true}, "Bash,BashOutput,KillShell,Edit,Write,MultiEdit,NotebookEdit"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			args := turnArgs(harness.Turn{Tools: tt.tools})
			if tt.want == "" {
				for _, arg := range args {
					if arg == "--disallowedTools" {
						t.Fatalf("unexpected --disallowedTools in %v", args)
					}
				}
				return
			}
			for i, arg := range args {
				if arg == "--disallowedTools" && i+1 < len(args) && args[i+1] == tt.want {
					return
				}
			}
			t.Fatalf("missing --disallowedTools %q in %v", tt.want, args)
		})
	}
}

func TestChatArgs(t *testing.T) {
	args := turnArgs(harness.Turn{Tools: harness.ToolPolicy{NoShell: true, NoEdit: true}})
	want := map[string]string{
		"--setting-sources": "project,local",
		"--tools":           "WebSearch,WebFetch,ToolSearch",
		"--allowedTools":    "WebSearch,WebFetch,ToolSearch",
	}
	for flag, value := range want {
		found := false
		for i, arg := range args {
			if arg == flag && i+1 < len(args) && args[i+1] == value {
				found = true
			}
		}
		if !found {
			t.Fatalf("missing %s %s in %v", flag, value, args)
		}
	}
	noEditArgs := turnArgs(harness.Turn{Tools: harness.ToolPolicy{NoShell: true}})
	for _, arg := range noEditArgs {
		if arg == "--setting-sources" || arg == "--tools" {
			t.Fatalf("only a chat turn narrows the built-in tools: %v", noEditArgs)
		}
	}
}

func TestCaptainArgsDisableBuiltInsAndWeb(t *testing.T) {
	args := turnArgs(harness.Turn{
		Tools: harness.ToolPolicy{NoShell: true, NoEdit: true, NoWeb: true, MCPOnly: true},
	})
	want := map[string]string{
		"--setting-sources": "",
		"--tools":           "",
	}
	for flag, value := range want {
		found := false
		for i, arg := range args {
			if arg == flag && i+1 < len(args) && args[i+1] == value {
				found = true
			}
		}
		if !found {
			t.Fatalf("missing %s %q in %v", flag, value, args)
		}
	}
	joined := strings.Join(args, " ")
	if strings.Contains(joined, "--allowedTools WebSearch") {
		t.Fatalf("captain must not allow web tools: %v", args)
	}
	if !strings.Contains(joined, "WebSearch,WebFetch") {
		t.Fatalf("captain must disallow WebSearch and WebFetch: %v", args)
	}
	deferredArgs := turnArgs(harness.Turn{
		MCPDeferred: true,
		Tools:       harness.ToolPolicy{NoShell: true, NoEdit: true, NoWeb: true, MCPOnly: true},
	})
	if !strings.Contains(strings.Join(deferredArgs, " "), "--tools ToolSearch") {
		t.Fatalf("deferred captain should keep ToolSearch only: %v", deferredArgs)
	}
}

func TestLightweightArgs(t *testing.T) {
	args := turnArgs(harness.Turn{Lightweight: true, Tools: harness.ToolPolicy{NoShell: true, NoEdit: true}})
	want := map[string]string{
		"--setting-sources": "",
		"--tools":           "",
		"--system-prompt":   "Responde solo con el resultado solicitado, sin explicaciones.",
	}
	for flag, value := range want {
		found := false
		for i, arg := range args {
			if arg == flag && i+1 < len(args) && args[i+1] == value {
				found = true
			}
		}
		if !found {
			t.Fatalf("missing %s %q in %v", flag, value, args)
		}
	}
	if !slices.Contains(args, "--no-session-persistence") {
		t.Fatalf("lightweight turn would be saved: %v", args)
	}
	if slices.Contains(turnArgs(harness.Turn{}), "--no-session-persistence") {
		t.Fatal("a normal turn must be saved")
	}
	for _, arg := range args {
		if arg == "--allowedTools" || arg == "project,local" || arg == "WebSearch,WebFetch" {
			t.Fatalf("lightweight turn kept chat tools: %v", args)
		}
	}
}

func TestGolden(t *testing.T) {
	for _, name := range []string{"claude", "claude-split"} {
		t.Run(name, func(t *testing.T) {
			parse := LineParser("r1")
			goldentest.Check(t, name, goldentest.Lines(t, name+".jsonl", parse))
		})
	}
}

// The recording is a real run of Claude Code 2.1 answering AskUserQuestion
// over --permission-prompt-tool stdio.
func TestSessionAsks(t *testing.T) {
	in := &buffer{}
	s := newClaudeSession(harness.Turn{RunID: "r1", FullAccess: true}, in)
	events := goldentest.Lines(t, "claude-question.jsonl", s.handle)
	goldentest.Check(t, "claude-question", events)
	var req *harness.Request
	for _, e := range events {
		if r, ok := e.(harness.RequestOpened); ok {
			req = &r.Request
		}
	}
	if req == nil || req.Kind != "question" || req.MessageID != "toolu_012fnMxnrm9guShHDg3VdSMb" || len(req.Questions) != 1 {
		t.Fatalf("request: %+v", req)
	}
	if in.closed {
		t.Fatal("stdin closed after the result")
	}
	if err := s.Respond(req.ID, [][]string{{"Blue"}}); err != nil {
		t.Fatal(err)
	}
	var resp struct {
		Response struct {
			RequestID string `json:"request_id"`
			Response  struct {
				Behavior     string `json:"behavior"`
				UpdatedInput struct {
					Answers map[string]string `json:"answers"`
				} `json:"updatedInput"`
			} `json:"response"`
		} `json:"response"`
	}
	if err := json.Unmarshal(in.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	r := resp.Response
	if r.RequestID != req.ID || r.Response.Behavior != "allow" || r.Response.UpdatedInput.Answers["Which color do you prefer?"] != "Blue" {
		t.Fatalf("response: %s", in.String())
	}
	if err := s.Respond(req.ID, nil); !errors.Is(err, harness.ErrNoRequest) {
		t.Fatalf("second answer: %v", err)
	}
}

func TestSessionDeniesWithoutAccess(t *testing.T) {
	in := &buffer{}
	s := newClaudeSession(harness.Turn{RunID: "r1"}, in)
	s.handle([]byte(`{"type":"control_request","request_id":"q1","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"ls"}}}`), func(harness.Event) {})
	if !bytes.Contains(in.Bytes(), []byte(`"behavior":"deny"`)) {
		t.Fatalf("response: %s", in.String())
	}
}

func TestLedgerUsesFinalOutputOnce(t *testing.T) {
	parse := LineParser("run")
	var steps []harness.StepUsage
	for _, line := range []string{
		`{"type":"stream_event","event":{"type":"message_start","message":{"id":"msg","model":"test","usage":{"input_tokens":20,"cache_read_input_tokens":80,"output_tokens":1}}}}`,
		`{"type":"assistant","message":{"id":"msg","model":"test","usage":{"input_tokens":20,"cache_read_input_tokens":80,"output_tokens":1}}}`,
		`{"type":"stream_event","event":{"type":"message_delta","usage":{"output_tokens":10}}}`,
		`{"type":"assistant","message":{"id":"msg","model":"test","usage":{"input_tokens":20,"cache_read_input_tokens":80,"output_tokens":1}}}`,
		`{"type":"result","subtype":"success"}`,
	} {
		parse([]byte(line), func(e harness.Event) {
			if s, ok := e.(harness.StepUsage); ok {
				steps = append(steps, s)
			}
		})
	}
	want := []harness.StepUsage{{Model: "test", Input: 20, CacheRead: 80, Output: 10}}
	if !reflect.DeepEqual(steps, want) {
		t.Fatalf("steps = %+v, want %+v", steps, want)
	}
}

// A failed tool sends tool_use_result as a string; its result must still
// close the tool, or the chat keeps it running forever.
func TestFailedToolResultClosesTheTool(t *testing.T) {
	var events []harness.Event
	parse := LineParser("r1")
	for _, line := range []string{
		`{"type":"assistant","message":{"id":"m1","content":[{"type":"tool_use","id":"t1","name":"mcp__dory__ask_user","input":{"question":"¿Seguimos?"}}]}}`,
		`{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","is_error":true,"content":"MCP server \"dory\" tool \"ask_user\" sent no response or progress for 300s; aborting."}]},"tool_use_result":"Error: MCP server \"dory\" tool \"ask_user\" sent no response or progress for 300s; aborting."}`,
	} {
		parse([]byte(line), func(e harness.Event) { events = append(events, e) })
	}
	for _, e := range events {
		if d, ok := e.(harness.ToolDone); ok {
			if d.ItemID != "t1" || d.Status != "failed" {
				t.Fatalf("tool completion = %+v", d)
			}
			return
		}
	}
	t.Fatalf("no ToolDone in %#v", events)
}
