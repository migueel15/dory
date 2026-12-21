package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/runtime"
)

func TestLightUpdateStripsPayloadAndClipsRunes(t *testing.T) {
	longText := strings.Repeat("texto acumulado largo ", 100)
	longDiff := strings.Repeat("+linea de diff muy larga\n", 100)
	longCmd := strings.Repeat("cmdé ", 100)
	longPattern := strings.Repeat("patró", 100)
	longQuery := strings.Repeat("búsqu", 100)

	origMsg := &harness.Message{
		ID:        "m1",
		Role:      "tool",
		Text:      longText,
		Detail:    longDiff,
		Streaming: true,
		Tool: &harness.ToolCall{
			Kind:    "edit",
			Name:    "Edit",
			Tool:    "write_file",
			Path:    "/tmp/a.go",
			Command: longCmd,
			Pattern: longPattern,
			Query:   longQuery,
			Input:   longDiff,
			Files: []harness.FileEdit{
				{Path: "/tmp/first.go", Diff: longDiff},
				{Path: "/tmp/second.go", Diff: longDiff},
			},
		},
	}
	u := runtime.Update{
		ThreadID: "t1",
		Status:   "working",
		Error:    "",
		Message:  origMsg,
	}

	raw, err := json.Marshal(lightUpdate(u))
	if err != nil {
		t.Fatalf("marshal lightUpdate: %v", err)
	}
	s := string(raw)
	for _, forbidden := range []string{"texto acumulado", "linea de diff", "/tmp/second.go", `"text"`, `"detail"`, `"input"`, `"diff"`} {
		if strings.Contains(s, forbidden) {
			t.Fatalf("light event contains %q: %s", forbidden, s)
		}
	}

	var decoded struct {
		ThreadID string `json:"thread_id"`
		Status   string `json:"status"`
		Message  struct {
			Role string `json:"role"`
			Tool struct {
				Kind    string `json:"kind"`
				Tool    string `json:"tool"`
				Path    string `json:"path"`
				Command string `json:"command"`
				Pattern string `json:"pattern"`
				Query   string `json:"query"`
				Files   []struct {
					Path string `json:"path"`
				} `json:"files"`
			} `json:"tool"`
		} `json:"message"`
	}
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal lightUpdate: %v", err)
	}
	if decoded.ThreadID != "t1" || decoded.Status != "working" || decoded.Message.Role != "tool" {
		t.Fatalf("unexpected header fields: %+v", decoded)
	}
	if decoded.Message.Tool.Kind != "edit" || decoded.Message.Tool.Tool != "write_file" || decoded.Message.Tool.Path != "/tmp/a.go" {
		t.Fatalf("unexpected tool fields: %+v", decoded.Message.Tool)
	}
	if len(decoded.Message.Tool.Files) != 1 || decoded.Message.Tool.Files[0].Path != "/tmp/first.go" {
		t.Fatalf("expected only first file, got %+v", decoded.Message.Tool.Files)
	}
	for name, val := range map[string]string{
		"command": decoded.Message.Tool.Command,
		"pattern": decoded.Message.Tool.Pattern,
		"query":   decoded.Message.Tool.Query,
	} {
		if !utf8.ValidString(val) {
			t.Fatalf("%s is not valid UTF-8", name)
		}
		if n := utf8.RuneCountInString(val); n != maxEventFieldRunes {
			t.Fatalf("%s rune count = %d, want %d", name, n, maxEventFieldRunes)
		}
	}

	// Ensure original shared structs were not mutated.
	if origMsg.Text != longText || len(origMsg.Tool.Files) != 2 || origMsg.Tool.Command != longCmd {
		t.Fatal("original message or tool call was mutated")
	}

	// Assistant long text should produce a tiny event with only thread_id and role.
	assistantRaw, err := json.Marshal(lightUpdate(runtime.Update{
		ThreadID: "t2",
		Message:  &harness.Message{Role: "assistant", Text: longText},
	}))
	if err != nil {
		t.Fatalf("marshal assistant lightUpdate: %v", err)
	}
	if string(assistantRaw) != `{"thread_id":"t2","message":{"role":"assistant"}}` {
		t.Fatalf("unexpected assistant event: %s", assistantRaw)
	}
}

func TestEventsDedupAndStatusReset(t *testing.T) {
	last := make(map[string][]byte)
	process := func(u runtime.Update) bool {
		raw, _ := json.Marshal(lightUpdate(u))
		if u.Status != "" {
			delete(last, u.ThreadID)
			return true
		}
		if bytes.Equal(last[u.ThreadID], raw) {
			return false
		}
		last[u.ThreadID] = raw
		return true
	}

	frag := runtime.Update{ThreadID: "t1", Message: &harness.Message{Role: "assistant", Text: "a"}}
	if !process(frag) {
		t.Fatal("first fragment should be sent")
	}
	frag2 := runtime.Update{ThreadID: "t1", Message: &harness.Message{Role: "assistant", Text: "ab"}}
	if process(frag2) {
		t.Fatal("identical second fragment should be skipped")
	}
	if !process(runtime.Update{ThreadID: "t1", Status: "working"}) {
		t.Fatal("status event should be sent")
	}
	if !process(frag2) {
		t.Fatal("fragment after status change should be sent again")
	}
	if !process(runtime.Update{ThreadID: "t1", Status: "idle"}) {
		t.Fatal("idle status event should be sent")
	}
	if _, ok := last["t1"]; ok {
		t.Fatal("idle status should clear remembered thread entry")
	}
}

type blockingResponseWriter struct {
	mu      sync.Mutex
	header  http.Header
	flushed chan struct{}
	once    sync.Once
	block   chan struct{}
}

func (b *blockingResponseWriter) Header() http.Header { return b.header }
func (b *blockingResponseWriter) WriteHeader(int)     {}
func (b *blockingResponseWriter) Write(p []byte) (int, error) {
	return len(p), nil
}
func (b *blockingResponseWriter) Flush() {
	b.once.Do(func() { close(b.flushed) })
	<-b.block
}

func TestEventsOverflowClosesSlowSubscriberAndServeEnds(t *testing.T) {
	e := NewEvents(nil)

	fast := make(chan Change, 256)
	e.mu.Lock()
	e.subs[fast] = struct{}{}
	e.mu.Unlock()
	fastReceived := make(chan Change, 512)
	stopFast := make(chan struct{})
	defer close(stopFast)
	go func() {
		for {
			select {
			case c, ok := <-fast:
				if !ok {
					return
				}
				fastReceived <- c
			case <-stopFast:
				return
			}
		}
	}()

	bw := &blockingResponseWriter{
		header:  make(http.Header),
		flushed: make(chan struct{}),
		block:   make(chan struct{}),
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req := httptest.NewRequest(http.MethodGet, "/api/events?scope=notices", nil).WithContext(ctx)

	done := make(chan struct{})
	go func() {
		defer close(done)
		e.serve(bw, req)
	}()

	<-bw.flushed

	// Fill the slow subscriber's buffer beyond capacity (256) while serve is blocked in Flush.
	for i := 0; i < 257; i++ {
		e.Changed("notice", "n")
		select {
		case <-fastReceived:
		case <-time.After(time.Second):
			t.Fatalf("fast subscriber did not receive event %d", i)
		}
	}

	// Fast subscriber should still be registered.
	e.mu.Lock()
	subCount := len(e.subs)
	_, fastOK := e.subs[fast]
	e.mu.Unlock()
	if subCount != 1 || !fastOK {
		t.Fatalf("expected only fast subscriber left, got count=%d fastOK=%v", subCount, fastOK)
	}

	// Unblock Flush; serve should observe the closed channel and return promptly.
	close(bw.block)
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("serve did not return after overflow closed its channel")
	}

	// Fast subscriber still receives new changes after slow subscriber was dropped.
	e.Notify(Change{Entity: "notice", ID: "after"})
	deadline := time.After(2 * time.Second)
	for {
		select {
		case c := <-fastReceived:
			if c.ID == "after" {
				return
			}
		case <-deadline:
			t.Fatal("fast subscriber did not receive event after slow subscriber overflow")
		}
	}
}
