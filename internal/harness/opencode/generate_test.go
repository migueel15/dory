package opencode

import (
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/harness"
)

func oneShot(t *testing.T, handler http.HandlerFunc) []harness.Event {
	t.Helper()
	server := httptest.NewServer(handler)
	defer server.Close()
	turn := harness.Turn{RunID: "r1", Text: "título", Model: "go/fast", Effort: "low", Lightweight: true}
	events := make(chan harness.Event, 64)
	s := &openCodeSession{api: &openCodeAPI{base: server.URL}, turn: turn, events: events, parser: newOpenCodeEvents("r1"), done: make(chan struct{})}
	go s.run(t.Context(), events)
	var out []harness.Event
	timeout := time.After(10 * time.Second)
	for {
		select {
		case e, ok := <-events:
			if !ok {
				return out
			}
			out = append(out, e)
		case <-timeout:
			t.Fatal("the turn did not end")
		}
	}
}

func TestLightweightTurnOpensNoSession(t *testing.T) {
	calls := 0
	events := oneShot(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/experimental/generate/text" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		body, _ := io.ReadAll(r.Body)
		if want := `{"model":{"id":"fast","providerID":"go","variant":"low"},"prompt":"título"}`; string(body) != want {
			t.Errorf("body = %s", body)
		}
		// The first answer comes before the server has loaded its models.
		if calls++; calls == 1 {
			w.WriteHeader(http.StatusNotFound)
			io.WriteString(w, `{"_tag":"ModelNotFoundError"}`)
			return
		}
		io.WriteString(w, `{"data":{"text":"Hola"}}`)
	})
	if len(events) != 2 || calls != 2 {
		t.Fatalf("calls = %d, events = %+v", calls, events)
	}
	if text, ok := events[0].(harness.TextDone); !ok || text.Text != "Hola" || text.Kind != harness.Assistant {
		t.Fatalf("answer = %+v", events[0])
	}
	if end, ok := events[1].(harness.TurnEnded); !ok || end.Reason != harness.Completed {
		t.Fatalf("end = %+v", events[1])
	}
}

func TestLightweightTurnDeletesItsSession(t *testing.T) {
	var calls []string
	oneShot(t, func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/prompt") { // concurrent with the events
			calls = append(calls, r.Method+" "+r.URL.Path)
		}
		switch r.URL.Path {
		case "/api/experimental/generate/text": // an OpenCode without it
			w.WriteHeader(http.StatusNotFound)
		case "/api/session":
			io.WriteString(w, `{"data":{"id":"ses_1"}}`)
		}
		// The event stream ends at once: the turn fails, and is deleted anyway.
	})
	if !slices.Contains(calls, "POST /api/session") || calls[len(calls)-1] != "DELETE /api/session/ses_1" {
		t.Fatalf("calls = %v", calls)
	}
}
