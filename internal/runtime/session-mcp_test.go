package runtime

import (
	"context"
	"errors"
	"github.com/migueel15/dory/internal/harness/claude"
	"github.com/migueel15/dory/internal/harness/codex"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/config"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/harness"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestPrepareMCP(t *testing.T) {
	const secret = "test-node-secret"
	srv := sdk.NewServer(&sdk.Implementation{Name: "dory", Version: "test"}, nil)
	sdk.AddTool(srv, &sdk.Tool{Name: "browser_tabs"}, func(_ context.Context, _ *sdk.CallToolRequest, _ struct{}) (*sdk.CallToolResult, any, error) {
		return nil, struct{}{}, nil
	})
	mcp := sdk.NewStreamableHTTPHandler(func(*http.Request) *sdk.Server { return srv }, &sdk.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	server := httptest.NewServer(auth.Middleware(nil, config.Config{}, secret)(mcp))
	defer server.Close()

	m := NewManager(nil, nil, "", t.TempDir(), testNodeState(t), nil, codex.Codex{}, claude.Claude{})
	m.MCPURL, m.MCPToken = server.URL+"/mcp", secret
	turn := Turn{ThreadID: "one", Text: "continúa"}
	commit, err := m.prepareMCP(t.Context(), data.Thread{ID: "one", Provider: "codex"}, &turn)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if turn.Text != "continúa" || !strings.HasPrefix(turn.Instructions, "# Dory") || strings.Contains(turn.Instructions, "## Browser") {
		t.Fatalf("instructions must travel apart from the prompt: %q", turn.Text)
	}
	if _, err := checkMCP(t.Context(), server.URL+"/mcp?thread=two", turn.MCPToken); err == nil || !strings.Contains(err.Error(), "HTTP 401") {
		t.Fatalf("credential accepted for the wrong thread: %v", err)
	}
	server.Close()
	if _, err := m.prepareMCP(t.Context(), data.Thread{ID: "one", Provider: "claude"}, &turn); err == nil || !strings.Contains(err.Error(), "claude: MCP de Dory") {
		t.Fatalf("unexpected connection error: %v", err)
	}
}

func TestPrepareMCPDeferredExposure(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"get_task"}]}}`))
	}))
	defer server.Close()

	m := NewManager(nil, nil, "", t.TempDir(), testNodeState(t), nil, codex.Codex{}, claude.Claude{})
	m.MCPURL, m.MCPToken = server.URL+"/mcp?existing=1", "test-node-secret"
	m.MCPDeferredTools = func() bool { return true }

	codex := Turn{ThreadID: "one"}
	if _, err := m.prepareMCP(t.Context(), data.Thread{ID: "one", Provider: "codex"}, &codex); err != nil {
		t.Fatal(err)
	}
	if q := mustQuery(t, codex.MCPURL); q.Has("tools") || q.Get("existing") != "1" || q.Get("thread") != "one" {
		t.Fatalf("codex uses native deferred loading without tools=deferred, got %q", codex.MCPURL)
	}
	if !codex.MCPDeferred {
		t.Fatal("codex must enable native MCPDeferred when the setting is on")
	}
	if strings.Contains(codex.Instructions, "tool_search") {
		t.Fatal("native deferred instructions must not explain tool_search")
	}

	// Claude Code defers tools natively, so it keeps the full catalog URL.
	claudeTurn := Turn{ThreadID: "one"}
	if _, err := m.prepareMCP(t.Context(), data.Thread{ID: "one", Provider: "claude"}, &claudeTurn); err != nil {
		t.Fatal(err)
	}
	if q := mustQuery(t, claudeTurn.MCPURL); q.Has("tools") {
		t.Fatalf("claude must keep the full catalog, got %q", claudeTurn.MCPURL)
	}
	if !claudeTurn.MCPDeferred {
		t.Fatal("claude must enable native MCPDeferred when the setting is on")
	}

	// The setting off gives every harness the full catalog.
	m.MCPDeferredTools = func() bool { return false }
	off := Turn{ThreadID: "one"}
	if _, err := m.prepareMCP(t.Context(), data.Thread{ID: "one", Provider: "codex"}, &off); err != nil {
		t.Fatal(err)
	}
	if q := mustQuery(t, off.MCPURL); q.Has("tools") || off.MCPDeferred {
		t.Fatalf("deferred exposure must follow the setting, got %q deferred=%v", off.MCPURL, off.MCPDeferred)
	}
	if strings.Contains(off.Instructions, "tool_search") {
		t.Fatal("full catalog instructions must not explain tool_search")
	}
}

func threadStateTestManager(t *testing.T) (*Manager, *data.Store) {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"get_task"},{"name":"artifact_read"}]}}`))
	}))
	t.Cleanup(server.Close)
	m, store := manager(t)
	m.MCPURL, m.MCPToken = server.URL+"/mcp", "test-node-secret"
	return m, store
}

func TestPrepareMCPInstructionsStayStatic(t *testing.T) {
	ctx := t.Context()
	m, store := threadStateTestManager(t)
	p, _ := store.Projects().Create(ctx, data.Project{Slug: "dory", Name: "Dory"})
	repo, err := store.Repositories().Upsert(ctx, data.Repository{ProjectID: p.ID, RemoteURL: "https://github.com/x/dory.git", DefaultBranch: "main"})
	if err != nil {
		t.Fatal(err)
	}
	issue := int64(7)
	task, _ := store.Tasks().Create(ctx, data.Task{ProjectID: &p.ID, Title: "Ficha", Stage: "inbox", IssueNumber: &issue})
	th, err := store.Threads().Create(ctx, data.Thread{NodeID: m.node, ProjectID: &p.ID, TaskID: &task.ID, Branch: "feat/7-ficha", Provider: "codex", Mode: "code", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}

	turn1 := Turn{ThreadID: th.ID, Dir: "/w", Text: "hola"}
	commit, err := m.prepareMCP(ctx, th, &turn1)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	inst1 := turn1.Instructions
	if !strings.Contains(inst1, "## This thread") || !strings.Contains(inst1, "Project dory") || !strings.Contains(inst1, "x/dory.git") {
		t.Fatalf("static thread card missing from instructions: %q", inst1)
	}
	if strings.Contains(inst1, task.ID) || strings.Contains(inst1, "feat/7-ficha") {
		t.Fatalf("dynamic state leaked into instructions: %q", inst1)
	}
	if !strings.HasPrefix(turn1.Text, "<thread_state>") || !strings.Contains(turn1.Text, task.ID) {
		t.Fatalf("first turn must carry the initial thread state in the user message: %q", turn1.Text)
	}

	if _, err := store.Tasks().Patch(ctx, task.ID, data.Fields{"stage": "ready"}); err != nil {
		t.Fatal(err)
	}
	doc, _ := store.Artifacts().Create(ctx, data.Artifact{Title: "Notas"})
	if _, err := store.ArtifactLinks().Upsert(ctx, data.ArtifactLink{ArtifactID: doc.ID, ThreadID: th.ID}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.ThreadPulls().Link(ctx, th.ID, repo.ID, 12, "feat/7-ficha", "mcp"); err != nil {
		t.Fatal(err)
	}

	th.Branch = "feat/7-otra"
	turn2 := Turn{ThreadID: th.ID, Dir: "/w", Text: "sigue", Session: "s-1"}
	commit, err = m.prepareMCP(ctx, th, &turn2)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if turn2.Instructions != inst1 {
		t.Fatalf("instructions changed between turns:\n--- turn 1 ---\n%s\n--- turn 2 ---\n%s", inst1, turn2.Instructions)
	}
	if !strings.HasPrefix(turn2.Text, "<thread_state_update>") {
		t.Fatalf("changed dynamic state must prepend an update: %q", turn2.Text)
	}
	for _, want := range []string{"ready", "Notas", "x/dory#12", "feat/7-otra"} {
		if !strings.Contains(turn2.Text, want) {
			t.Fatalf("update missing %q: %q", want, turn2.Text)
		}
	}
}

func TestPrepareMCPThreadStateUpdateOnlyOnChange(t *testing.T) {
	ctx := t.Context()
	m, store := threadStateTestManager(t)
	p, _ := store.Projects().Create(ctx, data.Project{Slug: "dory", Name: "Dory"})
	issue := int64(7)
	task, _ := store.Tasks().Create(ctx, data.Task{ProjectID: &p.ID, Title: "Ficha", Stage: "inbox", IssueNumber: &issue})
	th, err := store.Threads().Create(ctx, data.Thread{NodeID: m.node, ProjectID: &p.ID, TaskID: &task.ID, Branch: "feat/7-ficha", Provider: "codex", Mode: "code", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}

	turn1 := Turn{ThreadID: th.ID, Dir: "/w", Text: "hola"}
	commit, err := m.prepareMCP(ctx, th, &turn1)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if !strings.HasPrefix(turn1.Text, "<thread_state>") || strings.Contains(turn1.Text, "<thread_state_update>") {
		t.Fatalf("first turn must use thread_state: %q", turn1.Text)
	}

	turn2 := Turn{ThreadID: th.ID, Dir: "/w", Text: "sin cambios", Session: "s-1"}
	commit, err = m.prepareMCP(ctx, th, &turn2)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if turn2.Text != "sin cambios" {
		t.Fatalf("unchanged state must not inject anything, got %q", turn2.Text)
	}

	if _, err := store.Tasks().Patch(ctx, task.ID, data.Fields{"stage": "ready"}); err != nil {
		t.Fatal(err)
	}
	turn3 := Turn{ThreadID: th.ID, Dir: "/w", Text: "cambió", Session: "s-1"}
	commit, err = m.prepareMCP(ctx, th, &turn3)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if !strings.HasPrefix(turn3.Text, "<thread_state_update>") || !strings.Contains(turn3.Text, "ready") {
		t.Fatalf("changed state must inject an update: %q", turn3.Text)
	}

	turn4 := Turn{ThreadID: th.ID, Dir: "/w", Text: "otra vez", Session: "s-1"}
	commit, err = m.prepareMCP(ctx, th, &turn4)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if turn4.Text != "otra vez" {
		t.Fatalf("unchanged state after update must inject nothing, got %q", turn4.Text)
	}
}

func TestPrepareMCPKeepsSlashCommandsClean(t *testing.T) {
	ctx := t.Context()
	m, store := threadStateTestManager(t)
	p, _ := store.Projects().Create(ctx, data.Project{Slug: "dory", Name: "Dory"})
	issue := int64(7)
	task, _ := store.Tasks().Create(ctx, data.Task{ProjectID: &p.ID, Title: "Ficha", Stage: "inbox", IssueNumber: &issue})
	th, err := store.Threads().Create(ctx, data.Thread{NodeID: m.node, ProjectID: &p.ID, TaskID: &task.ID, Branch: "feat/7-ficha", Provider: "codex", Mode: "code", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}

	slash := Turn{ThreadID: th.ID, Dir: "/w", Text: "/help", Session: "s-1"}
	commit, err := m.prepareMCP(ctx, th, &slash)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if slash.Text != "/help" {
		t.Fatalf("slash command must not carry a thread state block: %q", slash.Text)
	}
	if !strings.Contains(slash.Instructions, "## This thread") {
		t.Fatalf("slash command must keep the static thread card: %q", slash.Instructions)
	}

	normal := Turn{ThreadID: th.ID, Dir: "/w", Text: "hola", Session: "s-1"}
	commit, err = m.prepareMCP(ctx, th, &normal)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if !strings.HasPrefix(normal.Text, "<thread_state>") || !strings.Contains(normal.Text, task.ID) {
		t.Fatalf("normal turn after a slash command must still send the initial state: %q", normal.Text)
	}

	if _, err := store.Tasks().Patch(ctx, task.ID, data.Fields{"stage": "ready"}); err != nil {
		t.Fatal(err)
	}
	slash2 := Turn{ThreadID: th.ID, Dir: "/w", Text: "/status", Session: "s-1"}
	commit, err = m.prepareMCP(ctx, th, &slash2)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if slash2.Text != "/status" {
		t.Fatalf("slash command must not carry an update: %q", slash2.Text)
	}

	afterSlash := Turn{ThreadID: th.ID, Dir: "/w", Text: "sigue", Session: "s-1"}
	commit, err = m.prepareMCP(ctx, th, &afterSlash)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if !strings.HasPrefix(afterSlash.Text, "<thread_state_update>") || !strings.Contains(afterSlash.Text, "ready") {
		t.Fatalf("state change skipped by a slash command must be sent on the next normal turn: %q", afterSlash.Text)
	}
}

func TestPrepareMCPSlashCommandKeepsStaticInstructions(t *testing.T) {
	ctx := t.Context()
	m, store := threadStateTestManager(t)
	p, _ := store.Projects().Create(ctx, data.Project{Slug: "dory", Name: "Dory"})
	issue := int64(7)
	task, _ := store.Tasks().Create(ctx, data.Task{ProjectID: &p.ID, Title: "Ficha", Stage: "inbox", IssueNumber: &issue})
	th, err := store.Threads().Create(ctx, data.Thread{NodeID: m.node, ProjectID: &p.ID, TaskID: &task.ID, Branch: "feat/7-ficha", Provider: "codex", Mode: "code", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}

	first := Turn{ThreadID: th.ID, Dir: "/w", Text: "hola", Session: "s-1"}
	commit, err := m.prepareMCP(ctx, th, &first)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if !strings.Contains(first.Instructions, "## This thread") {
		t.Fatalf("first turn must include the static thread card: %q", first.Instructions)
	}
	inst1 := first.Instructions

	if _, err := store.Tasks().Patch(ctx, task.ID, data.Fields{"stage": "ready"}); err != nil {
		t.Fatal(err)
	}
	slash := Turn{ThreadID: th.ID, Dir: "/w", Text: "/compact", Session: "s-1"}
	commit, err = m.prepareMCP(ctx, th, &slash)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if slash.Instructions != inst1 || !strings.Contains(slash.Instructions, "## This thread") {
		t.Fatalf("slash command must keep the static instructions:\n--- before ---\n%s\n--- slash ---\n%s", inst1, slash.Instructions)
	}
	if slash.Text != "/compact" {
		t.Fatalf("slash command must not carry a thread state block: %q", slash.Text)
	}

	after := Turn{ThreadID: th.ID, Dir: "/w", Text: "sigue", Session: "s-1"}
	commit, err = m.prepareMCP(ctx, th, &after)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if !strings.HasPrefix(after.Text, "<thread_state_update>") || !strings.Contains(after.Text, "ready") {
		t.Fatalf("context change skipped by the slash command must be sent next: %q", after.Text)
	}
}

func TestPrepareMCPRetryWithEmptySessionResendsThreadState(t *testing.T) {
	ctx := t.Context()
	m, store := threadStateTestManager(t)
	p, _ := store.Projects().Create(ctx, data.Project{Slug: "dory", Name: "Dory"})
	issue := int64(7)
	task, _ := store.Tasks().Create(ctx, data.Task{ProjectID: &p.ID, Title: "Ficha", Stage: "inbox", IssueNumber: &issue})
	th, err := store.Threads().Create(ctx, data.Thread{NodeID: m.node, ProjectID: &p.ID, TaskID: &task.ID, Branch: "feat/7-ficha", Provider: "codex", Mode: "code", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}

	first := Turn{ThreadID: th.ID, Dir: "/w", Text: "hola", Session: "s-1"}
	commit, err := m.prepareMCP(ctx, th, &first)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if !strings.HasPrefix(first.Text, "<thread_state>") {
		t.Fatalf("first turn must send thread_state: %q", first.Text)
	}

	retry := Turn{ThreadID: th.ID, Dir: "/w", Text: "hola", Session: ""}
	commit, err = m.prepareMCP(ctx, th, &retry)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if !strings.HasPrefix(retry.Text, "<thread_state>") || strings.Contains(retry.Text, "<thread_state_update>") {
		t.Fatalf("retry with an empty session must resend thread_state: %q", retry.Text)
	}
}

func TestPrepareMCPSessionChangeUpdatesState(t *testing.T) {
	ctx := t.Context()
	m, store := threadStateTestManager(t)
	p, _ := store.Projects().Create(ctx, data.Project{Slug: "dory", Name: "Dory"})
	issue := int64(7)
	task, _ := store.Tasks().Create(ctx, data.Task{ProjectID: &p.ID, Title: "Ficha", Stage: "inbox", IssueNumber: &issue})
	th, err := store.Threads().Create(ctx, data.Thread{NodeID: m.node, ProjectID: &p.ID, TaskID: &task.ID, Branch: "feat/7-ficha", Provider: "codex", Mode: "code", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}

	first := Turn{ThreadID: th.ID, Dir: "/w", Text: "hola", Session: "s-1"}
	commit, err := m.prepareMCP(ctx, th, &first)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	inst1 := first.Instructions

	second := Turn{ThreadID: th.ID, Dir: "/w", Text: "sigue", Session: "s-2"}
	commit, err = m.prepareMCP(ctx, th, &second)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if !strings.HasPrefix(second.Text, "<thread_state>") || strings.Contains(second.Text, "<thread_state_update>") {
		t.Fatalf("new session must resend thread_state: %q", second.Text)
	}
	if second.Instructions != inst1 {
		t.Fatalf("static instructions must stay cached across sessions:\n--- first ---\n%s\n--- second ---\n%s", inst1, second.Instructions)
	}
	m.threadStateMu.Lock()
	gotSession := ""
	if st := m.threadStates[th.ID]; st != nil {
		gotSession = st.session
	}
	m.threadStateMu.Unlock()
	if gotSession != "s-2" {
		t.Fatalf("thread state must record session s-2, got %q", gotSession)
	}

	third := Turn{ThreadID: th.ID, Dir: "/w", Text: "otra vez", Session: "s-2"}
	commit, err = m.prepareMCP(ctx, th, &third)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if third.Text != "otra vez" {
		t.Fatalf("later turn in the same session must not re-inject thread state: %q", third.Text)
	}
}

func TestPrepareMCPCommitsThreadStateOnlyOnCommit(t *testing.T) {
	ctx := t.Context()
	m, store := threadStateTestManager(t)
	p, _ := store.Projects().Create(ctx, data.Project{Slug: "dory", Name: "Dory"})
	issue := int64(7)
	task, _ := store.Tasks().Create(ctx, data.Task{ProjectID: &p.ID, Title: "Ficha", Stage: "inbox", IssueNumber: &issue})
	th, err := store.Threads().Create(ctx, data.Thread{NodeID: m.node, ProjectID: &p.ID, TaskID: &task.ID, Branch: "feat/7-ficha", Provider: "codex", Mode: "code", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}

	first := Turn{ThreadID: th.ID, Dir: "/w", Text: "hola", Session: "s-1"}
	if _, err := m.prepareMCP(ctx, th, &first); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(first.Text, "<thread_state>") {
		t.Fatalf("first turn must get thread_state: %q", first.Text)
	}
	retry := Turn{ThreadID: th.ID, Dir: "/w", Text: "hola", Session: "s-1"}
	commit, err := m.prepareMCP(ctx, th, &retry)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(retry.Text, "<thread_state>") {
		t.Fatalf("uncommitted state must not suppress the next thread_state: %q", retry.Text)
	}
	commit()

	if _, err := store.Tasks().Patch(ctx, task.ID, data.Fields{"stage": "ready"}); err != nil {
		t.Fatal(err)
	}
	update := Turn{ThreadID: th.ID, Dir: "/w", Text: "sigue", Session: "s-1"}
	if _, err := m.prepareMCP(ctx, th, &update); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(update.Text, "<thread_state_update>") || !strings.Contains(update.Text, "ready") {
		t.Fatalf("changed state must get an update: %q", update.Text)
	}
	retryUpdate := Turn{ThreadID: th.ID, Dir: "/w", Text: "sigue", Session: "s-1"}
	commit, err = m.prepareMCP(ctx, th, &retryUpdate)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(retryUpdate.Text, "<thread_state_update>") || !strings.Contains(retryUpdate.Text, "ready") {
		t.Fatalf("uncommitted update must be retried: %q", retryUpdate.Text)
	}
	commit()
	unchanged := Turn{ThreadID: th.ID, Dir: "/w", Text: "sigue", Session: "s-1"}
	commit, err = m.prepareMCP(ctx, th, &unchanged)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if unchanged.Text != "sigue" {
		t.Fatalf("committed unchanged state must not inject anything: %q", unchanged.Text)
	}
}

type failingStartProvider struct {
	id    string
	turns chan Turn
}

func (p failingStartProvider) Info() harness.Info { return harness.Info{ID: p.id, Driver: p.id} }
func (p failingStartProvider) Usage(context.Context) ([]Window, error) {
	return nil, ErrNoUsage
}
func (p failingStartProvider) Detect(context.Context) Status {
	return Status{ID: p.id, Installed: true}
}
func (p failingStartProvider) Start(_ context.Context, turn Turn) (Session, error) {
	p.turns <- turn
	return nil, errors.New("start failed")
}

func TestManagerRetriesThreadStateWhenStartFails(t *testing.T) {
	ctx := t.Context()
	m, _ := threadStateTestManager(t)
	failing := failingStartProvider{"failing", make(chan Turn, 2)}
	m.registry.Register(failing)
	th, err := registerTestThread(ctx, m, data.Thread{Provider: failing.id, Mode: "code"})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := m.start(ctx, th, Queued{RunID: newRunID(), Text: "hola"}); err == nil {
		t.Fatal("expected start failure")
	}
	if _, err := m.start(ctx, th, Queued{RunID: newRunID(), Text: "hola"}); err == nil {
		t.Fatal("expected start failure")
	}
	for i := range 2 {
		turn := receive(t, failing.turns)
		if !strings.HasPrefix(turn.Text, "<thread_state>") || strings.Contains(turn.Text, "<thread_state_update>") {
			t.Fatalf("attempt %d after start failure must resend thread_state: %q", i+1, turn.Text)
		}
	}
}

func TestManagerResetsThreadStateBeforeProviderSwitch(t *testing.T) {
	ctx := t.Context()
	m, store := threadStateTestManager(t)
	a := failingStartProvider{"a", make(chan Turn, 1)}
	b := failingStartProvider{"b", make(chan Turn, 1)}
	m.registry.Register(a)
	m.registry.Register(b)
	th, err := registerTestThread(ctx, m, data.Thread{Provider: a.id, Mode: "code"})
	if err != nil {
		t.Fatal(err)
	}
	turn := Turn{ThreadID: th.ID, Dir: th.ID, Text: "hola"}
	commit, err := m.prepareMCP(ctx, th, &turn)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if _, err := store.Threads().Get(ctx, th.ID); err != nil {
		t.Fatal(err)
	}
	switched := th
	switched.Provider = b.id
	if _, err := m.start(ctx, switched, Queued{RunID: newRunID(), Text: "cambio"}); err == nil {
		t.Fatal("expected start failure")
	}
	got := receive(t, b.turns)
	if !strings.HasPrefix(got.Text, "<thread_state>") || strings.Contains(got.Text, "<thread_state_update>") {
		t.Fatalf("provider switch must reset and resend thread_state: %q", got.Text)
	}
}

func TestThreadStateUnlinkArtifactsSendsUpdate(t *testing.T) {
	ctx := t.Context()
	m, store := threadStateTestManager(t)
	doc, _ := store.Artifacts().Create(ctx, data.Artifact{Title: "Notas"})
	th, err := store.Threads().Create(ctx, data.Thread{NodeID: m.node, Provider: "codex", Mode: "chat", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.ArtifactLinks().Upsert(ctx, data.ArtifactLink{ArtifactID: doc.ID, ThreadID: th.ID}); err != nil {
		t.Fatal(err)
	}
	first := Turn{ThreadID: th.ID, Dir: "/w", Text: "hola", Session: "s-1"}
	commit, err := m.prepareMCP(ctx, th, &first)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if !strings.HasPrefix(first.Text, "<thread_state>") || !strings.Contains(first.Text, "Notas") {
		t.Fatalf("first turn must include the linked artifact: %q", first.Text)
	}
	if _, err := m.db.ExecContext(ctx, `DELETE FROM artifact_links WHERE thread_id = ?`, th.ID); err != nil {
		t.Fatal(err)
	}
	second := Turn{ThreadID: th.ID, Dir: "/w", Text: "sigue", Session: "s-1"}
	commit, err = m.prepareMCP(ctx, th, &second)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	want := "<thread_state_update>\n- No active artifacts or linked task.\n</thread_state_update>\n\nsigue"
	if second.Text != want {
		t.Fatalf("unlinking all artifacts must send an empty-state update:\n got %q\nwant %q", second.Text, want)
	}
}

func TestThreadStateAddsProjectAfterStartingWithoutOne(t *testing.T) {
	ctx := t.Context()
	m, store := threadStateTestManager(t)
	th, err := store.Threads().Create(ctx, data.Thread{NodeID: m.node, Provider: "codex", Mode: "code", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	first := Turn{ThreadID: th.ID, Dir: "/w", Text: "hola", Session: "s-1"}
	commit, err := m.prepareMCP(ctx, th, &first)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if !strings.Contains(first.Instructions, "No project") {
		t.Fatalf("static card must start without a project: %q", first.Instructions)
	}
	inst1 := first.Instructions

	p, _ := store.Projects().Create(ctx, data.Project{Slug: "dory", Name: "Dory"})
	if _, err := store.Repositories().Upsert(ctx, data.Repository{ProjectID: p.ID, RemoteURL: "https://github.com/x/dory.git", DefaultBranch: "main"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Threads().Patch(ctx, th.ID, data.Fields{"project_id": p.ID}); err != nil {
		t.Fatal(err)
	}
	updated, err := store.Threads().Get(ctx, th.ID)
	if err != nil {
		t.Fatal(err)
	}
	second := Turn{ThreadID: th.ID, Dir: "/w", Text: "sigue", Session: "s-1"}
	commit, err = m.prepareMCP(ctx, updated, &second)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if second.Instructions != inst1 {
		t.Fatalf("static instructions must stay cached:\n--- first ---\n%s\n--- second ---\n%s", inst1, second.Instructions)
	}
	if !strings.HasPrefix(second.Text, "<thread_state_update>") {
		t.Fatalf("new project must travel as a dynamic update: %q", second.Text)
	}
	for _, want := range []string{"Project dory", "x/dory.git", "default branch main"} {
		if !strings.Contains(second.Text, want) {
			t.Fatalf("dynamic update missing %q: %q", want, second.Text)
		}
	}
}

func TestRebindWorkspaceResetsThreadState(t *testing.T) {
	ctx := t.Context()
	m, _ := threadStateTestManager(t)
	th, err := registerTestThread(ctx, m, data.Thread{Provider: "codex", Mode: "code"})
	if err != nil {
		t.Fatal(err)
	}
	first := Turn{ThreadID: th.ID, Dir: "/w", Text: "hola", Session: "s-1"}
	commit, err := m.prepareMCP(ctx, th, &first)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if err := m.RebindWorkspace(ctx, th.ID, th.Provider, t.TempDir(), "main"); err != nil {
		t.Fatal(err)
	}
	second := Turn{ThreadID: th.ID, Dir: "/w", Text: "sigue", Session: "s-1"}
	commit, err = m.prepareMCP(ctx, th, &second)
	if err != nil {
		t.Fatal(err)
	}
	commit()
	if !strings.HasPrefix(second.Text, "<thread_state>") || strings.Contains(second.Text, "<thread_state_update>") {
		t.Fatalf("rebinding workspace must reset the thread state: %q", second.Text)
	}
}

func mustQuery(t *testing.T, raw string) url.Values {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return u.Query()
}

func TestBuildInstructions(t *testing.T) {
	got := buildInstructions("claude", "opus", []string{"subagent_spawn", "artifact_read", "artifact_edit", "artifact_create", "device_list"}, true, false, false, "")
	if !strings.Contains(got, "through claude, as opus") || !strings.Contains(got, "ToolSearch") {
		t.Fatalf("missing runtime header: %q", got)
	}
	if !strings.Contains(got, "## Subagents") {
		t.Fatal("subagents rule must be visible from the start")
	}
	if !strings.Contains(got, "- Artifacts:") {
		t.Fatal("offered deferred group lacks its compact index line")
	}
	if strings.Contains(got, "## Artifacts") {
		t.Fatal("deferred groups must not send their detailed rules")
	}
	if strings.Contains(got, "## Devices") || strings.Contains(got, "- Devices:") || strings.Contains(got, "## Threads") || strings.Contains(got, "- Threads:") {
		t.Fatal("guidance sent for tools the catalog does not offer")
	}
	if strings.Contains(buildInstructions("codex", "", nil, false, false, false, ""), "ToolSearch") {
		t.Fatal("ToolSearch hint is only for Claude Code")
	}
}

func withFastCheckMCPTimers(t *testing.T, timeout, delay time.Duration) {
	t.Helper()
	prevTimeout, prevDelay := checkMCPAttemptTimeout, checkMCPRetryDelay
	checkMCPAttemptTimeout, checkMCPRetryDelay = timeout, delay
	t.Cleanup(func() {
		checkMCPAttemptTimeout, checkMCPRetryDelay = prevTimeout, prevDelay
	})
}

func TestCheckMCPRetriesTransientConnectionError(t *testing.T) {
	withFastCheckMCPTimers(t, 200*time.Millisecond, 5*time.Millisecond)
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if attempts.Add(1) < 3 {
			if hj, ok := w.(http.Hijacker); ok {
				if conn, _, err := hj.Hijack(); err == nil {
					_ = conn.Close()
					return
				}
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"get_task"}]}}`))
	}))
	defer server.Close()

	tools, err := checkMCP(t.Context(), server.URL, "token")
	if err != nil {
		t.Fatalf("expected retry to succeed, got %v", err)
	}
	if got := attempts.Load(); got != 3 {
		t.Fatalf("expected 3 attempts, got %d", got)
	}
	if len(tools) != 1 || tools[0] != "get_task" {
		t.Fatalf("unexpected tools: %v", tools)
	}
}

func TestCheckMCPRetriesAttemptTimeout(t *testing.T) {
	withFastCheckMCPTimers(t, 40*time.Millisecond, 5*time.Millisecond)
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if attempts.Add(1) == 1 {
			select {
			case <-r.Context().Done():
			case <-time.After(300 * time.Millisecond):
			}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"search"}]}}`))
	}))
	defer server.Close()

	tools, err := checkMCP(t.Context(), server.URL, "token")
	if err != nil {
		t.Fatalf("expected retry after timeout to succeed, got %v", err)
	}
	if got := attempts.Load(); got != 2 {
		t.Fatalf("expected 2 attempts, got %d", got)
	}
	if len(tools) != 1 || tools[0] != "search" {
		t.Fatalf("unexpected tools: %v", tools)
	}
}

func TestCheckMCPReturnsErrorAfterExhaustingAttempts(t *testing.T) {
	withFastCheckMCPTimers(t, 50*time.Millisecond, 5*time.Millisecond)
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		if hj, ok := w.(http.Hijacker); ok {
			if conn, _, err := hj.Hijack(); err == nil {
				_ = conn.Close()
				return
			}
		}
	}))
	defer server.Close()

	_, err := checkMCP(t.Context(), server.URL, "token")
	if err == nil {
		t.Fatal("expected error after exhausting retries")
	}
	if got := attempts.Load(); got != checkMCPMaxAttempts {
		t.Fatalf("expected %d attempts, got %d", checkMCPMaxAttempts, got)
	}
}

func TestCheckMCPDoesNotRetryPermanentErrors(t *testing.T) {
	withFastCheckMCPTimers(t, 200*time.Millisecond, 5*time.Millisecond)

	t.Run("http status error", func(t *testing.T) {
		var attempts atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			attempts.Add(1)
			http.Error(w, "unauthorized", http.StatusUnauthorized)
		}))
		defer server.Close()

		_, err := checkMCP(t.Context(), server.URL, "token")
		if err == nil || !strings.Contains(err.Error(), "HTTP 401") {
			t.Fatalf("expected HTTP 401 error, got %v", err)
		}
		if got := attempts.Load(); got != 1 {
			t.Fatalf("expected 1 attempt for HTTP 401, got %d", got)
		}
	})

	t.Run("empty catalog", func(t *testing.T) {
		var attempts atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			attempts.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}`))
		}))
		defer server.Close()

		_, err := checkMCP(t.Context(), server.URL, "token")
		if err == nil {
			t.Fatal("expected error for empty catalog")
		}
		if got := attempts.Load(); got != 1 {
			t.Fatalf("expected 1 attempt for empty catalog, got %d", got)
		}
	})

	t.Run("unsupported scheme", func(t *testing.T) {
		_, err := checkMCP(t.Context(), "ftp://127.0.0.1/mcp", "token")
		if err == nil {
			t.Fatal("expected error for unsupported scheme")
		}
	})
}

func TestCheckMCPRespectsContextCancellation(t *testing.T) {
	withFastCheckMCPTimers(t, 200*time.Millisecond, 200*time.Millisecond)
	ctx, cancel := context.WithCancel(t.Context())
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		cancel()
		if hj, ok := w.(http.Hijacker); ok {
			if conn, _, err := hj.Hijack(); err == nil {
				_ = conn.Close()
				return
			}
		}
	}))
	defer server.Close()

	_, err := checkMCP(ctx, server.URL, "token")
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
	if got := attempts.Load(); got != 1 {
		t.Fatalf("expected 1 attempt when cancelled, got %d", got)
	}
}

func TestPrepareMCPSkipsConnectorsOnProbe(t *testing.T) {
	var probeConnectors string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		probeConnectors = r.URL.Query().Get("connectors")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"get_task"}]}}`))
	}))
	defer server.Close()

	m := NewManager(nil, nil, "", t.TempDir(), testNodeState(t), nil, codex.Codex{}, claude.Claude{})
	m.MCPURL, m.MCPToken = server.URL+"/mcp", "test-node-secret"

	turn := Turn{ThreadID: "one"}
	if _, err := m.prepareMCP(t.Context(), data.Thread{ID: "one", Provider: "codex"}, &turn); err != nil {
		t.Fatal(err)
	}
	if probeConnectors != "none" {
		t.Fatalf("checkMCP probe must send connectors=none, got %q", probeConnectors)
	}
	if q := mustQuery(t, turn.MCPURL); q.Has("connectors") {
		t.Fatalf("turn.MCPURL must keep external connectors, got %q", turn.MCPURL)
	}
	if !strings.HasPrefix(turn.Instructions, "# Dory") {
		t.Fatalf("unexpected instructions: %q", turn.Instructions)
	}
}
