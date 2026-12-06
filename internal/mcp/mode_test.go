package mcp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/domain/threadmode"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

// listTools returns the names of the tools a thread's server offers over HTTP.
func listTools(t *testing.T, handler http.Handler, thread string) map[string]bool {
	t.Helper()
	body := strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)
	target := "/mcp"
	if thread != "" {
		target += "?thread=" + thread
	}
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, target, body)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	var reply struct {
		Result struct {
			Tools []struct{ Name string }
		}
	}
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &reply) != nil {
		t.Fatalf("tools/list response %d: %s", rec.Code, rec.Body)
	}
	out := map[string]bool{}
	for _, tool := range reply.Result.Tools {
		out[tool.Name] = true
	}
	return out
}

func modeStore(t *testing.T) (*data.Store, data.Thread) {
	t.Helper()
	ctx := t.Context()
	db, err := localdb.Open(ctx, filepath.Join(t.TempDir(), "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	thread, err := store.Threads().Create(ctx, data.Thread{NodeID: log.Node(), Mode: string(threadmode.Chat)})
	if err != nil {
		t.Fatal(err)
	}
	return store, thread
}

func TestChatThreadHidesDevelopmentTools(t *testing.T) {
	store, thread := modeStore(t)
	handler := Handler(&Deps{Store: store})
	have := listTools(t, handler, thread.ID)
	for _, name := range []string{"get_task", "save_task", "terminal_open", "start_service", "create_pull", "plan_read", "device_list"} {
		if have[name] {
			t.Errorf("chat thread exposes %s", name)
		}
	}
	for _, name := range []string{"artifact_create", "recall", "remember", "render_html", "thread_create", "list_skills"} {
		if !have[name] {
			t.Errorf("chat thread is missing %s", name)
		}
	}
	// The browser is on by default, so its tools follow the chat profile.
	if !have["browser_open"] {
		t.Error("chat thread is missing browser_open")
	}
}

func TestChatThreadBrowserFollowsNodeSetting(t *testing.T) {
	store, thread := modeStore(t)
	handler := Handler(&Deps{Store: store, AgentsUseBrowser: func() bool { return false }})
	for name := range listTools(t, handler, thread.ID) {
		if strings.HasPrefix(name, "browser_") {
			t.Errorf("browser setting off, but %s is exposed", name)
		}
	}
}

func TestCodeThreadKeepsDevelopmentTools(t *testing.T) {
	store, thread := modeStore(t)
	if _, err := store.Threads().Patch(t.Context(), thread.ID, data.Fields{"mode": string(threadmode.Code)}); err != nil {
		t.Fatal(err)
	}
	handler := Handler(&Deps{Store: store})
	for _, target := range []string{thread.ID, ""} {
		have := listTools(t, handler, target)
		for _, name := range []string{"get_task", "save_task", "terminal_open", "start_service", "create_pull", "plan_read"} {
			if !have[name] {
				t.Errorf("code thread (thread=%q) is missing %s", target, name)
			}
		}
	}
}

func TestUnknownThreadFallsBackToCode(t *testing.T) {
	store, _ := modeStore(t)
	handler := Handler(&Deps{Store: store})
	have := listTools(t, handler, "does-not-exist")
	for _, name := range []string{"get_task", "terminal_open", "plan_read"} {
		if !have[name] {
			t.Errorf("unknown thread is missing %s", name)
		}
	}
}

func TestServerCacheReusesGroupSets(t *testing.T) {
	s := &Deps{}
	cache := &serverCache{}
	first := cache.get(s, groupsFor(threadmode.Chat, false, true))
	second := cache.get(s, groupsFor(threadmode.Chat, false, true))
	if first != second {
		t.Fatal("the same group set built two servers")
	}
	other := cache.get(s, groupsFor(threadmode.Code, false, true))
	if other == first {
		t.Fatal("different group sets share a server")
	}
	if groupKey(groupsFor(threadmode.Chat, false, true)) != "artifacts,browser,memories,skills,threads,ui" {
		t.Fatalf("unexpected key %q", groupKey(groupsFor(threadmode.Chat, false, true)))
	}
}
