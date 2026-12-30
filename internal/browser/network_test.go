package browser

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestNetworkConsoleEntries(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	closed, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closedAddr := closed.Addr().String()
	closed.Close()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			urls, _ := json.Marshal([]string{
				"http://" + r.Host + "/e404?token=topsecret&x=1",
				"http://" + r.Host + "/e500?password=hidden",
				"http://" + r.Host + "/ok200?private=yes",
				"http://" + closedAddr + "/refused?key=secret",
			})
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprintf(w, `<script>Promise.allSettled(%s.map(u => fetch(u))).then(() => { document.title = "done"; });</script>`, urls)
		case "/e404":
			w.WriteHeader(http.StatusNotFound)
		case "/e500":
			w.WriteHeader(http.StatusInternalServerError)
		case "/ok200":
			w.WriteHeader(http.StatusOK)
		default:
			w.WriteHeader(http.StatusNoContent)
		}
	}))
	defer srv.Close()

	if _, err := m.Open(ctx, "th", srv.URL+"/", false); err != nil {
		t.Fatal(err)
	}
	var entries []ConsoleEntry
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		entries, err = m.Console(ctx, "th", "")
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range entries {
			if e.Level == "network" && strings.Contains(e.Text, "/refused") {
				goto evaluated
			}
		}
	}
evaluated:
	time.Sleep(200 * time.Millisecond)
	entries, err = m.Console(ctx, "th", "")
	if err != nil {
		t.Fatal(err)
	}
	counts := map[string]int{}
	for _, e := range entries {
		if e.Level != "network" {
			continue
		}
		if strings.Contains(e.Text, "/ok200") {
			t.Errorf("200 response should not be logged: %+v", e)
		}
		for _, path := range []string{"/e404", "/e500", "/refused"} {
			if strings.Contains(e.Text, path) {
				counts[path]++
			}
		}
		if e.Status == 0 && strings.Contains(e.Text, "/refused") {
			if !strings.Contains(e.Text, "net::ERR_CONNECTION_REFUSED") {
				t.Errorf("refused text = %q", e.Text)
			}
			if e.Method != "GET" || e.URL == "" {
				t.Errorf("refused entry lacks method or url: %+v", e)
			}
		}
		for _, secret := range []string{"topsecret", "hidden", "private", "secret"} {
			if strings.Contains(e.Text, secret) || strings.Contains(e.URL, secret) {
				t.Errorf("query value %q leaked in %+v", secret, e)
			}
		}
		if strings.Contains(e.URL, "/e404") && !strings.Contains(e.URL, "?token=&x=") {
			t.Errorf("404 url query was not sanitized: %q", e.URL)
		}
	}
	for _, path := range []string{"/e404", "/e500", "/refused"} {
		if counts[path] != 1 {
			t.Errorf("%s appeared %d times, want 1: %+v", path, counts[path], entries)
		}
	}
}

func TestConsoleFilters(t *testing.T) {
	now := time.Now().UTC()
	entries := []ConsoleEntry{
		{Time: now.Add(-10 * time.Second), Level: "debug", Text: "debug uno"},
		{Time: now.Add(-9 * time.Second), Level: "log", Text: "log dos"},
		{Time: now.Add(-8 * time.Second), Level: "info", Text: "info tres"},
		{Time: now.Add(-7 * time.Second), Level: "warning", Text: "warning cuatro"},
		{Time: now.Add(-6 * time.Second), Level: "error", Text: "error cinco"},
		{Time: now.Add(-5 * time.Second), Level: "exception", Text: "exception seis"},
		{Time: now.Add(-4 * time.Second), Level: "network", Text: "GET http://x/e404 404"},
	}
	for _, tc := range []struct {
		name string
		q    ConsoleQuery
		want int
	}{
		{"all", ConsoleQuery{}, 7},
		{"log minimum", ConsoleQuery{Level: "log"}, 6},
		{"info minimum", ConsoleQuery{Level: "info"}, 6},
		{"warning minimum", ConsoleQuery{Level: "warning"}, 4},
		{"error minimum includes exception and network", ConsoleQuery{Level: "error"}, 3},
		{"since", ConsoleQuery{Since: now.Add(-5 * time.Second), Level: "error"}, 2},
		{"grep", ConsoleQuery{Grep: "warning|e404"}, 2},
		{"limit keeps newest and counts more", ConsoleQuery{Limit: 3}, 3},
	} {
		out, more, err := FilterConsole(entries, tc.q)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if len(out) != tc.want {
			t.Errorf("%s: got %d want %d: %+v", tc.name, len(out), tc.want, out)
		}
		if tc.name == "limit keeps newest and counts more" {
			if more != 4 || out[0].Level != "error" || out[2].Level != "network" {
				t.Errorf("limit result: more=%d out=%+v", more, out)
			}
		}
	}
	if _, _, err := FilterConsole(entries, ConsoleQuery{Grep: "("}); err == nil {
		t.Fatal("invalid regular expression must fail")
	}
}

func TestPendingNetworkLimit(t *testing.T) {
	m := &Manager{}
	p := &page{}
	for i := 0; i < maxPendingNetwork+10; i++ {
		params := fmt.Sprintf(`{"requestId":"r%d","request":{"method":"GET","url":"http://example.com/%d?x=%d"},"wallTime":%d}`,
			i, i, i, 1700000000+i)
		m.networkEvent(p, "Network.requestWillBeSent", json.RawMessage(params))
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(p.pending) != maxPendingNetwork {
		t.Fatalf("pending = %d, want %d", len(p.pending), maxPendingNetwork)
	}
	if _, ok := p.pending["r0"]; ok {
		t.Error("oldest pending request was not discarded")
	}
	if _, ok := p.pending[fmt.Sprintf("r%d", maxPendingNetwork+9)]; !ok {
		t.Error("newest pending request is missing")
	}
	for _, req := range p.pending {
		if !strings.Contains(req.URL, "?x=") {
			t.Errorf("url was not sanitized: %q", req.URL)
		}
	}
}

func TestAppendConsoleTruncatesRunes(t *testing.T) {
	p := &page{}
	p.appendConsole(ConsoleEntry{Time: time.Now(), Level: "log", Text: strings.Repeat("é", maxConsoleText+5)})
	if len([]rune(p.console[0].Text)) != maxConsoleText {
		t.Fatalf("text length = %d", len([]rune(p.console[0].Text)))
	}
}
