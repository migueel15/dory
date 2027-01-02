package opencode

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync/atomic"
	"testing"

	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/kit/goldentest"
)

// The recording is a real opencode serve 2.3 session whose question tool
// opened a form, answered with "Blue".
func TestEventsAsk(t *testing.T) {
	p := newOpenCodeEvents("r1")
	events := goldentest.Lines(t, "opencode-serve.jsonl", func(line []byte, emit func(harness.Event)) {
		p.handle("ses_e11afe441ffeZFhNs6jAXPCuXv", line, emit)
	})
	goldentest.Check(t, "opencode-serve", events)
	var req *harness.Request
	var steps []harness.StepUsage
	for _, e := range events {
		switch e := e.(type) {
		case harness.RequestOpened:
			req = &e.Request
		case harness.StepUsage:
			steps = append(steps, e)
		}
	}
	want := []harness.StepUsage{{Model: "openai/gpt-6.2-astra", Input: 10463, Output: 57}, {Model: "openai/gpt-6.2-astra", Input: 10557, Output: 5}}
	if !reflect.DeepEqual(steps, want) {
		t.Fatalf("usage steps = %+v", steps)
	}
	if req == nil || req.ID != "frm_1ee50396b001pmpd6IsSWgo56S" || req.MessageID != "r1:call_92b74c10d9bf45839a397a67bf26805f" {
		t.Fatalf("request: %+v", req)
	}
	if f := p.fields[req.ID]; len(f) != 1 || f[0].Key != "q0" || f[0].Type != "string" {
		t.Fatalf("fields: %+v", f)
	}
}

func TestEventsOtherSession(t *testing.T) {
	p := newOpenCodeEvents("r1")
	events := goldentest.Lines(t, "opencode-serve.jsonl", func(line []byte, emit func(harness.Event)) {
		p.handle("ses_other", line, emit)
	})
	if len(events) != 0 {
		t.Fatalf("events of another session: %d", len(events))
	}
}

func TestConfigDeniesTools(t *testing.T) {
	t.Setenv("OPENCODE_CONFIG_CONTENT", `{"permission":{"webfetch":"allow"},"theme":"x"}`)
	raw := openCodeConfig(harness.ToolPolicy{NoShell: true, NoEdit: true}, false)
	var cfg struct {
		Permission map[string]string `json:"permission"`
		Theme      string            `json:"theme"`
	}
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.Permission["edit"] != "deny" || cfg.Permission["bash"] != "deny" {
		t.Fatalf("tools not denied: %s", raw)
	}
	if cfg.Permission["webfetch"] != "allow" || cfg.Theme != "x" {
		t.Fatalf("existing config was not merged: %s", raw)
	}
	if cfg.Permission["websearch"] != "allow" {
		t.Fatalf("chat must allow web search: %s", raw)
	}
	if got := openCodeConfig(harness.ToolPolicy{}, false); got != "" {
		t.Fatalf("a permissive turn needs no config: %s", got)
	}
}

func TestConfigCaptainDeniesWebAndBuiltins(t *testing.T) {
	raw := openCodeConfig(harness.ToolPolicy{NoShell: true, NoEdit: true, NoWeb: true, MCPOnly: true}, false)
	var cfg struct {
		Permission map[string]string `json:"permission"`
	}
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"edit", "bash", "webfetch", "websearch", "read", "glob", "grep", "list", "task"} {
		if cfg.Permission[name] != "deny" {
			t.Fatalf("captain tool %q not denied in %s", name, raw)
		}
	}
}

func TestConfigLightweightDeniesEveryTool(t *testing.T) {
	raw := openCodeConfig(harness.ToolPolicy{}, true)
	var cfg struct {
		Permission map[string]string `json:"permission"`
	}
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"*", "edit", "bash", "webfetch", "websearch"} {
		if cfg.Permission[name] != "deny" {
			t.Fatalf("percent %q not denied in %s", name, raw)
		}
	}
}

func TestServerKeyIncludesTools(t *testing.T) {
	base := harness.Turn{Dir: "/w"}
	restricted := harness.Turn{Dir: "/w", Tools: harness.ToolPolicy{NoEdit: true}}
	light := harness.Turn{Dir: "/w", Lightweight: true}
	if openCodeServerKey(base) == openCodeServerKey(restricted) ||
		openCodeServerKey(base) == openCodeServerKey(light) {
		t.Fatal("a different tool policy or lightweight mode needs its own server")
	}
}

func TestRegisterDory(t *testing.T) {
	var registered, connected atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "PUT /api/experimental/mcp/dory":
			var body struct {
				Config struct {
					URL     string
					Headers map[string]string
				}
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil ||
				body.Config.URL != "http://localhost/mcp?thread=one" ||
				body.Config.Headers["Authorization"] != "Bearer thread-token" {
				t.Error("incorrect OpenCode MCP configuration")
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			registered.Store(true)
			w.WriteHeader(http.StatusNoContent)
		case "GET /api/mcp":
			connected.Store(registered.Load())
			io.WriteString(w, `{"data":[{"name":"dory","status":{"status":"connected"}}]}`)
		default:
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	api := openCodeAPI{base: server.URL}
	if err := api.registerDory(t.Context(), harness.Turn{MCPURL: "http://localhost/mcp?thread=one", MCPToken: "thread-token"}); err != nil {
		t.Fatal(err)
	}
	if !connected.Load() {
		t.Fatal("expected MCP status check after registration")
	}
}
