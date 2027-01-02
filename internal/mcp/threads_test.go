package mcp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/api"
	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/devices"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/mesh/peerapi"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/runtime"
)

func TestThreadControlTools(t *testing.T) {
	tools := toolsOf(t, build(&Deps{Devices: devices.NewManager()}, false, true))
	for _, n := range []string{"list_models", "list_threads", "get_thread", "thread_configure", "thread_send", "thread_stop", "subagent_spawn", "thread_create", "list_environments", "subagent_status", "subagent_cancel", "thread_archive", "thread_migrate"} {
		if tools[n] == nil {
			t.Errorf("missing %s", n)
		}
	}
	if !strings.Contains(tools["thread_create"].Description, "Not for subagents") || !strings.Contains(tools["subagent_spawn"].Description, "Not for an independent chat") {
		t.Error("thread_create and subagent_spawn do not say which one to use")
	}
	if !strings.Contains(tools["thread_configure"].Description, "continue_with") {
		t.Error("thread_configure does not explain continue_with")
	}
}

func TestTargetDefaultsToCaller(t *testing.T) {
	ctx := context.WithValue(context.Background(), threadKey{}, "self")
	if id, _ := target(ctx, ""); id != "self" {
		t.Fatalf("default target %q", id)
	}
	if id, _ := target(ctx, "other"); id != "other" {
		t.Fatalf("explicit target %q", id)
	}
	if _, err := target(context.Background(), ""); err == nil {
		t.Fatal("no thread accepted")
	}
}

func TestFindProjectAndEnvironment(t *testing.T) {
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
	p, err := store.Projects().Create(ctx, data.Project{Slug: "dory", Name: "Dory"})
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{p.ID, "dory", "DORY"} {
		if got, err := findProjectByName(ctx, store, name); err != nil || got.ID != p.ID {
			t.Fatalf("project %q: %+v %v", name, got, err)
		}
	}
	if _, err := findProjectByName(ctx, store, "nope"); err == nil {
		t.Fatal("unknown project accepted")
	}
	s := &Deps{Node: Node{ID: "n1", Name: "Portátil"}}
	for _, name := range []string{"", "local", "n1", "portátil"} {
		if got, err := findEnvironment(ctx, s, name); err != nil || got != "n1" {
			t.Fatalf("environment %q: %q %v", name, got, err)
		}
	}
	if _, err := findEnvironment(ctx, s, "servidor"); err == nil {
		t.Fatal("unknown environment accepted")
	}
}

type selectionProvider struct{ runtime.Provider }

func (selectionProvider) Info() harness.Info { return harness.Info{ID: "test"} }

func (selectionProvider) Detect(context.Context) runtime.Status {
	return runtime.Status{ID: "test", Installed: true, Models: []runtime.Model{{Slug: "model", Name: "Test Model", Efforts: []string{"high"}}}}
}

func TestAPIAndMCPUseSameThreadSelection(t *testing.T) {
	ctx := t.Context()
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
	rt := runtime.NewManager(db, store, log.Node(), dir, state, nil, selectionProvider{})
	settings := api.NewSettingsStore(state, api.Settings{})
	threads := &app.Threads{Store: store, Runtime: rt, Settings: settings, Node: log.Node(), DataDir: dir}
	s := &api.Server{Store: store, Runtime: rt, Node: api.Node{ID: log.Node()}, Settings: settings, Threads: threads}
	mux := http.NewServeMux()
	s.Register(mux)
	deps := &Deps{Store: store, Runtime: rt, Node: Node{ID: log.Node()}, Threads: threads}

	const selection = `{"provider":"test","model":"Test Model","effort":"HIGH"}`
	httpResponse := httptest.NewRecorder()
	mux.ServeHTTP(httpResponse, httptest.NewRequestWithContext(ctx, "POST", "/api/nodes/local/threads", strings.NewReader(selection)))
	var web peerapi.CreateThreadResponse
	if httpResponse.Code != http.StatusOK || json.Unmarshal(httpResponse.Body.Bytes(), &web) != nil || web.Thread == nil {
		t.Fatalf("API response %d: %s", httpResponse.Code, httpResponse.Body)
	}

	text, failed := agentCaller(t, deps, web.ThreadID)("thread_create", json.RawMessage(selection))
	if failed {
		t.Fatal(text)
	}
	var created peerapi.CreateThreadResponse
	if err := json.Unmarshal([]byte(text), &created); err != nil {
		t.Fatal(err)
	}
	got, err := store.Threads().Get(ctx, created.ThreadID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Provider != web.Thread.Provider || got.Model != web.Thread.Model || got.Effort != web.Thread.Effort || got.Model != "model" || got.Effort != "high" {
		t.Fatalf("MCP selection %+v, API selection %+v", got, *web.Thread)
	}
}

func TestMatchModelScoreFuzzyVersions(t *testing.T) {
	md := harness.Model{Slug: "opencode-go/deepseek-v4.1-flash", Name: "DeepSeek v4.1 Flash"}
	for _, tc := range []struct {
		query string
		want  int
	}{
		{query: "opencode-go/deepseek-v4.1-flash", want: 0},
		{query: "DeepSeek v4.1 Flash", want: 0},
		{query: "DeepSeek 4.1 Flash", want: 1},
		{query: "deepseek-4.1-flash", want: 1},
		{query: "deepseek V4.1 flash", want: 0},
		{query: "4.1 flash", want: 2},
		{query: "sonnet 4.5", want: -1},
	} {
		if got := matchModelScore(md, tc.query); got != tc.want {
			t.Errorf("matchModelScore(%q) = %d, want %d", tc.query, got, tc.want)
		}
	}
}

func TestGetThreadMessages(t *testing.T) {
	store, thread := modeStore(t)
	ctx := t.Context()
	db := store.LocalDB()
	state := nodestate.New(db)
	rt := runtime.NewManager(db, store, thread.NodeID, t.TempDir(), state, nil)
	deps := &Deps{Store: store, Runtime: rt, Node: Node{ID: thread.NodeID}}
	other, err := store.Threads().Create(ctx, data.Thread{NodeID: thread.NodeID})
	if err != nil {
		t.Fatal(err)
	}
	insert := func(threadID, id, role, text string) {
		t.Helper()
		_, err := db.ExecContext(ctx, `INSERT INTO thread_messages (thread_id, id, role, text, created_at, updated_at)
			VALUES (?, ?, ?, ?, '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z')`, threadID, id, role, text)
		if err != nil {
			t.Fatal(err)
		}
	}
	prefix := strings.Repeat("🪸", 4000)
	long := prefix + strings.Repeat("ñ", 12000) + "界…"
	insert(other.ID, "foreign", "user", "private")
	insert(thread.ID, "first", "user", prefix)
	insert(thread.ID, "hidden", "tool", "private")
	insert(thread.ID, "second", "assistant", "ok")
	insert(thread.ID, "third", "user", "question")
	insert(thread.ID, "long", "assistant", long)
	insert(thread.ID, "fourth", "user", "more")
	insert(thread.ID, "fifth", "user", "end")

	call := agentCaller(t, deps, other.ID)
	read := func(args map[string]any) map[string]any {
		t.Helper()
		args["thread_id"] = thread.ID
		text, failed := call("get_thread", args)
		var out map[string]any
		if failed || json.Unmarshal([]byte(text), &out) != nil || strings.Contains(text, "private") {
			t.Fatalf("get_thread(%v): %.200s", args, text)
		}
		return out
	}
	out := read(map[string]any{})
	msgs := out["messages"].([]any)
	if len(msgs) != 5 || out["next_before_id"] != "second" {
		t.Fatalf("unexpected window of %d messages, cursor %v", len(msgs), out["next_before_id"])
	}
	preview := msgs[2].(map[string]any)
	if preview["id"] != "long" || preview["text"] != prefix+"…" || preview["chars"] != float64(16002) || preview["truncated"] != true {
		t.Fatal("wrong message preview")
	}
	older := read(map[string]any{"before_id": out["next_before_id"]})
	previous := older["messages"].([]any)
	if len(previous) != 1 || older["next_before_id"] != nil || older["last_result"] != nil {
		t.Fatal("older window repeated messages or included hidden roles")
	}
	first := previous[0].(map[string]any)
	if first["id"] != "first" || first["text"] != prefix || first["truncated"] != false {
		t.Fatal("exactly 4000 characters should be preserved")
	}
	out = read(map[string]any{"messages": 1})
	if out["last_result_id"] != "long" || out["last_result_chars"] != float64(16002) || out["last_result_truncated"] != true || out["last_result"] != preview["text"] {
		t.Fatal("missing last_result outside the window")
	}
	page := read(map[string]any{"message_id": out["last_result_id"]})
	if page["next_offset"] != float64(16000) || page["chars"] != float64(16002) || page["messages"] != nil || page["last_result"] != nil {
		t.Fatal("wrong first page")
	}
	last := read(map[string]any{"message_id": page["message_id"], "offset": page["next_offset"]})
	if last["text"] != "界…" || last["next_offset"] != nil || last["truncated"] != false || page["text"].(string)+last["text"].(string) != long {
		t.Fatal("pages did not reconstruct the original text")
	}
	for _, args := range []map[string]any{
		{"message_id": "foreign"}, {"message_id": "hidden"}, {"before_id": "hidden"}, {"before_id": "missing"},
		{"message_id": "long", "offset": -1}, {"message_id": "long", "offset": 16003}, {"offset": 1},
		{"message_id": "long", "before_id": "second"}, {"message_id": "long", "messages": 1},
	} {
		args["thread_id"] = thread.ID
		if text, failed := call("get_thread", args); !failed || strings.Contains(text, "private") {
			t.Errorf("expected safe error for %v, got %.100s", args, text)
		}
	}

	t.Run("owner API", func(t *testing.T) {
		mux := http.NewServeMux()
		srv := api.Server{Store: store, Runtime: rt, Node: api.Node{ID: thread.NodeID}, Settings: api.NewSettingsStore(state, api.Settings{})}
		srv.Register(mux)
		peer := func(ctx context.Context, node, method, path string, in, out any) error {
			if node != thread.NodeID || method != http.MethodGet || in != nil {
				t.Fatalf("unexpected peer request to %s: %s %s", node, method, path)
			}
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, httptest.NewRequestWithContext(ctx, method, path, nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("%s returned %d", path, rec.Code)
			}
			return json.Unmarshal(rec.Body.Bytes(), out)
		}
		all, err := remoteMessages(ctx, peer, thread, "")
		if err != nil || len(all) != 7 || all[4].Text != long || all[4].ThreadID != thread.ID {
			t.Fatalf("unexpected owner view: %d messages, %v", len(all), err)
		}
		one, err := remoteMessages(ctx, peer, thread, "long")
		if err != nil || len(one) != 1 || one[0].Text != long {
			t.Fatalf("unexpected owner message: %d messages, %v", len(one), err)
		}
	})
}

func TestGetThreadOfflineOwner(t *testing.T) {
	store, thread := modeStore(t)
	db := store.LocalDB()
	rt := runtime.NewManager(db, store, "local", t.TempDir(), nodestate.New(db), nil)
	call := agentCaller(t, &Deps{Store: store, Runtime: rt, Node: Node{ID: "local"}}, thread.ID)
	text, failed := call("get_thread", map[string]any{})
	var out map[string]any
	if failed || json.Unmarshal([]byte(text), &out) != nil || out["id"] != thread.ID || out["messages_error"] == nil {
		t.Fatalf("offline summary: %s", text)
	}
	for _, field := range []string{"message_id", "before_id"} {
		if text, failed := call("get_thread", map[string]any{field: "m"}); !failed || !strings.Contains(text, "not reachable") {
			t.Errorf("offline %s: %s", field, text)
		}
	}
}
