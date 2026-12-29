package codex

import (
	"bytes"
	"encoding/json"
	"reflect"
	"testing"

	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/kit/goldentest"
)

type buffer struct {
	bytes.Buffer
	closed bool
}

func (b *buffer) Close() error { b.closed = true; return nil }

func (b *buffer) frames(t *testing.T) []codexRPC {
	t.Helper()
	var frames []codexRPC
	for _, line := range bytes.Split(bytes.TrimSpace(b.Bytes()), []byte("\n")) {
		var frame codexRPC
		if err := json.Unmarshal(line, &frame); err != nil {
			t.Fatalf("invalid RPC %q: %v", line, err)
		}
		frames = append(frames, frame)
	}
	return frames
}

// The recording is a real codex app-server 0.169 turn that asks with
// request_user_input; the test answers it the moment it arrives.
func TestSessionAsks(t *testing.T) {
	in := &buffer{}
	s := newCodexSession(harness.Turn{RunID: "r1", Dir: "/tmp/x", Text: "hola"}, in)
	if err := s.call("initialize", nil); err != nil {
		t.Fatal(err)
	}
	var req *harness.Request
	events := goldentest.Lines(t, "codex-app.jsonl", func(line []byte, emit func(harness.Event)) {
		s.handle(line, func(e harness.Event) {
			emit(e)
			if r, ok := e.(harness.RequestOpened); ok {
				req = &r.Request
				if err := s.Respond(req.ID, [][]string{{"Blue"}}); err != nil {
					t.Fatal(err)
				}
			}
		})
	})
	goldentest.Check(t, "codex-app", events)
	var calls []string
	var answer string
	for _, r := range in.frames(t) {
		if r.Method != "" {
			calls = append(calls, r.Method)
		} else {
			if answer != "" || string(r.ID) != "0" || len(r.Result) == 0 {
				t.Fatalf("unexpected response: %+v", r)
			}
			answer = string(r.Result)
		}
	}
	if want := []string{"initialize", "initialized", "thread/start", "turn/start"}; !reflect.DeepEqual(calls, want) {
		t.Fatalf("calls: %v", calls)
	}
	if answer != `{"answers":{"preferred_color":{"answers":["Blue"]}}}` {
		t.Fatalf("answer: %s", answer)
	}
	if req == nil || req.ID != "call_e7a712e8c08e4669868fc50a715562d6" || len(req.Questions) != 1 || req.Questions[0].ID != "preferred_color" {
		t.Fatalf("request: %+v", req)
	}
	// The process serves the next turn of the thread, so stdin stays open.
	if len(events) == 0 {
		t.Fatal("missing turn events")
	}
	if end, ok := events[len(events)-1].(harness.TurnEnded); !ok || end.Reason != harness.Completed || in.closed {
		t.Fatalf("end: %+v closed=%v", events[len(events)-1], in.closed)
	}
}

func TestChatConfig(t *testing.T) {
	in := &buffer{}
	s := newCodexSession(harness.Turn{RunID: "r1", Dir: "/tmp/x", Tools: harness.ToolPolicy{NoEdit: true, NoShell: true}}, in)
	if err := s.call("initialize", nil); err != nil {
		t.Fatal(err)
	}
	s.handle([]byte(`{"id":1,"result":{}}`), func(harness.Event) {})
	var params struct {
		Sandbox string `json:"sandbox"`
		Config  struct {
			WebSearch string `json:"web_search"`
			Features  struct {
				ShellTool *bool `json:"shell_tool"`
			} `json:"features"`
		} `json:"config"`
	}
	for _, r := range in.frames(t) {
		if r.Method == "thread/start" {
			if err := json.Unmarshal(r.Params, &params); err != nil {
				t.Fatal(err)
			}
		}
	}
	if params.Sandbox != "read-only" {
		t.Errorf("thread/start without read-only sandbox: %s", in.String())
	}
	if params.Config.WebSearch != "live" {
		t.Errorf("chat needs live web search: %s", in.String())
	}
	if params.Config.Features.ShellTool == nil || *params.Config.Features.ShellTool {
		t.Errorf("chat must disable the shell tool: %s", in.String())
	}
}

func TestLightweightConfig(t *testing.T) {
	in := &buffer{}
	s := newCodexSession(harness.Turn{RunID: "r1", Dir: "/tmp/x", Lightweight: true}, in)
	if err := s.call("initialize", nil); err != nil {
		t.Fatal(err)
	}
	s.handle([]byte(`{"id":1,"result":{}}`), func(harness.Event) {})
	var params struct {
		Ephemeral bool   `json:"ephemeral"`
		Sandbox   string `json:"sandbox"`
		Config    struct {
			WebSearch string `json:"web_search"`
			Features  struct {
				ShellTool *bool `json:"shell_tool"`
			} `json:"features"`
		} `json:"config"`
	}
	for _, r := range in.frames(t) {
		if r.Method == "thread/start" {
			if err := json.Unmarshal(r.Params, &params); err != nil {
				t.Fatal(err)
			}
		}
	}
	if !params.Ephemeral {
		t.Errorf("lightweight turn would be saved: %s", in.String())
	}
	if params.Sandbox != "read-only" {
		t.Errorf("lightweight turn without read-only sandbox: %s", in.String())
	}
	if params.Config.WebSearch != "disabled" {
		t.Errorf("lightweight turn must disable web search: %s", in.String())
	}
	if params.Config.Features.ShellTool == nil || *params.Config.Features.ShellTool {
		t.Errorf("lightweight turn must disable the shell tool: %s", in.String())
	}
}

func TestHidesMemoryCitations(t *testing.T) {
	s := newCodexSession(harness.Turn{RunID: "run"}, nil)
	var visible string
	notify := func(method string, params map[string]any, want string, emitted bool) {
		t.Helper()
		raw, err := json.Marshal(params)
		if err != nil {
			t.Fatal(err)
		}
		got := false
		s.notification(codexRPC{Method: method, Params: raw}, func(e harness.Event) {
			got = true
			switch e := e.(type) {
			case harness.TextDelta:
				visible += e.Delta
			case harness.TextDone:
				visible = e.Text
			}
		})
		if got != emitted || visible != want {
			t.Fatalf("%s: event = %t, text = %q; want event = %t, text = %q", method, got, visible, emitted, want)
		}
	}
	item := func(text string) map[string]any {
		return map[string]any{"item": map[string]any{"id": "msg", "type": "agentMessage", "text": text}}
	}
	delta := func(text, want string, emitted bool) {
		t.Helper()
		notify("item/agentMessage/delta", map[string]any{"itemId": "msg", "delta": text}, want, emitted)
	}
	notify("item/started", item(""), "", false)
	delta("Respuesta\n<oai-mem", "Respuesta\n", true)
	delta("-citation>\n<citation_entries>dato</citation_entries>", "Respuesta\n", false)
	delta("</oai-mem-", "Respuesta\n", false)
	delta("citation>\nFin", "Respuesta\n\nFin", true)
	notify("item/completed", item("Respuesta\n<oai-mem-citation>dato</oai-mem-citation>\nFin"), "Respuesta\n\nFin", true)
}
