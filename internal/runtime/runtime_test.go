package runtime

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/workspace"
)

// Event is what test providers emit.
type Event = harness.Event

// scripted is a test session over a channel of events.
type scripted struct {
	events  <-chan Event
	respond func(string, [][]string) error
}

func (s scripted) Events() <-chan Event { return s.events }
func (s scripted) Respond(id string, a [][]string) error {
	if s.respond == nil {
		return ErrNoRequest
	}
	return s.respond(id, a)
}

func adapt(events <-chan Event, respond func(string, [][]string) error) Session {
	return scripted{events, respond}
}

func manager(t *testing.T) (*Manager, *data.Store) {
	t.Helper()
	return replayManager(t, nil)
}

func replayManager(t *testing.T, gate <-chan struct{}) (*Manager, *data.Store) {
	t.Helper()
	ctx := context.Background()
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
	replay := Replay{File: filepath.Join("testdata", "claude.jsonl"), gate: gate}
	return NewManager(db, store, log.Node(), dir, nodestate.New(db), nil, replay), store
}

func receive[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case v, ok := <-ch:
		if !ok {
			t.Fatal("channel closed before expected value")
		}
		return v
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for channel")
		var zero T
		return zero
	}
}

func pendingRequest(t *testing.T, m *Manager, thread string) Request {
	t.Helper()
	for range 200 {
		rs, err := m.Requests(t.Context(), thread)
		if err != nil {
			t.Fatal(err)
		}
		if len(rs) == 1 && rs[0].ID != "" {
			return rs[0]
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("no pending request for %s", thread)
	return Request{}
}

func assertNoRequests(t *testing.T, m *Manager, thread string) {
	t.Helper()
	if rs, err := m.Requests(t.Context(), thread); err != nil || len(rs) != 0 {
		t.Fatalf("requests left: %+v, err = %v", rs, err)
	}
}

func wait(t *testing.T, store *data.Store, id, status string) data.Thread {
	t.Helper()
	for range 200 {
		th, err := store.Threads().Get(context.Background(), id)
		if err == nil && th.Status == status {
			return th
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("thread never reached %s", status)
	return data.Thread{}
}

func TestManagerRunsAndQueues(t *testing.T) {
	ctx := context.Background()
	release := make(chan struct{})
	defer close(release)
	m, store := replayManager(t, release)
	updates, stop := m.Subscribe("")
	defer stop()
	th, err := registerTestThread(ctx, m, data.Thread{Provider: "replay", Title: "Prueba"})
	if err != nil {
		t.Fatal(err)
	}
	var before int
	if err := m.db.QueryRowContext(ctx, "SELECT count(*) FROM ops").Scan(&before); err != nil {
		t.Fatal(err)
	}
	if err = m.Send(ctx, th.ID, "lista"); err != nil {
		t.Fatal(err)
	}
	if err = m.Send(ctx, th.ID, "otra vez"); err != nil {
		t.Fatal(err)
	}
	if q := m.Queue(th.ID); len(q) != 1 || q[0].Text != "otra vez" {
		t.Fatalf("queue: %+v", q)
	}
	// Wait for each replay to start, skipping the transient idle state between turns.
	for i := range 2 {
		select {
		case release <- struct{}{}:
		case <-time.After(3 * time.Second):
			t.Fatalf("turn %d never started", i+1)
		}
	}
	settled(t, m, th.ID)
	th = wait(t, store, th.ID, "idle")
	msgs, err := m.Messages(ctx, th.ID)
	if err != nil {
		t.Fatal(err)
	}
	users := 0
	for _, msg := range msgs {
		if msg.Role == "user" {
			users++
		}
	}
	// Both turns ran; the replay reuses message ids, so each turn adds its user message.
	if users != 2 || !th.Unread || th.ReadAt != nil || th.LastActivityAt == nil {
		t.Fatalf("users=%d thread=%+v", users, th)
	}
	var after int
	if err := m.db.QueryRowContext(ctx, "SELECT count(*) FROM ops").Scan(&after); err != nil || after != before {
		t.Fatalf("turns changed log size from %d to %d: %v", before, after, err)
	}
	var session string
	if err := m.db.QueryRow("SELECT session_id FROM thread_runtime WHERE thread_id = ?", th.ID).Scan(&session); err != nil {
		t.Fatal(err)
	}
	if session != "s-1" {
		t.Fatalf("session not kept: %q", session)
	}
	if len(updates) == 0 || len(m.Usage()["replay"]) != 2 {
		t.Fatal("no updates or usage published")
	}
}

func TestManagerInterrupt(t *testing.T) {
	ctx := context.Background()
	gate := make(chan struct{})
	defer close(gate)
	m, store := replayManager(t, gate)
	th, _ := registerTestThread(ctx, m, data.Thread{Provider: "replay"})
	if err := m.Send(ctx, th.ID, "larga"); err != nil {
		t.Fatal(err)
	}
	wait(t, store, th.ID, "working")
	if err := m.Interrupt(ctx, th.ID); err != nil {
		t.Fatal(err)
	}
	wait(t, store, th.ID, "idle")
	msgs, err := m.Messages(ctx, th.ID)
	if err != nil || len(msgs) == 0 {
		t.Fatalf("messages: %+v %v", msgs, err)
	}
	if last := msgs[len(msgs)-1]; last.Role != "interrupt" || last.Code != "turn.interrupted" {
		t.Fatalf("last message %+v", last)
	}
}

func TestRecoverMarksDeadTurns(t *testing.T) {
	ctx := context.Background()
	m, store := manager(t)
	th, _ := registerTestThread(ctx, m, data.Thread{Provider: "replay"})
	if err := store.SetThreadState(ctx, th.ID, "working", ""); err != nil {
		t.Fatal(err)
	}
	if err := m.Recover(ctx); err != nil {
		t.Fatal(err)
	}
	if got, _ := store.Threads().Get(ctx, th.ID); got.Status != "error" {
		t.Fatalf("status %s", got.Status)
	}
	msgs, err := m.Messages(ctx, th.ID)
	if err != nil || len(msgs) == 0 {
		t.Fatalf("messages: %+v %v", msgs, err)
	}
	if last := msgs[len(msgs)-1]; last.Role != "system" || last.Code != "node.restarted" || last.Text != "" {
		t.Fatalf("message %+v", last)
	}
}

func TestClearMessageHasCode(t *testing.T) {
	ctx := context.Background()
	m, _ := manager(t)
	th, _ := registerTestThread(ctx, m, data.Thread{Provider: "replay"})
	if err := m.Clear(ctx, th.ID); err != nil {
		t.Fatal(err)
	}
	msgs, err := m.Messages(ctx, th.ID)
	if err != nil || len(msgs) == 0 {
		t.Fatalf("messages: %+v %v", msgs, err)
	}
	if last := msgs[len(msgs)-1]; last.Role != "clear" || last.Code != "context.cleared" {
		t.Fatalf("message %+v", last)
	}
}

func TestWorktreePerThread(t *testing.T) {
	ctx := context.Background()
	m, _ := manager(t)
	repo := t.TempDir()
	for _, args := range [][]string{{"init", "-q", "-b", "main"}, {"-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "base"}} {
		if out, err := workspace.Run(ctx, repo, args...); err != nil {
			t.Fatalf("%s %v", out, err)
		}
	}
	th := data.Thread{ID: data.NewThreadID(), NodeID: m.node, Provider: "replay", Branch: "feat/1-prueba"}
	dir := filepath.Join(m.dataDir, "worktrees", th.ID)
	if err := workspace.AddWorktree(ctx, repo, dir, th.Branch, "main"); err != nil {
		t.Fatal(err)
	}
	th, err := m.Register(ctx, th, dir, "main")
	if err != nil {
		t.Fatal(err)
	}
	got, err := m.Dir(ctx, th.ID)
	if err != nil || got != dir {
		t.Fatalf("worktree = %q, want %q, err = %v", got, dir, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "nuevo.txt"), []byte("hola\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := workspace.Run(ctx, dir, "add", "nuevo.txt"); err != nil {
		t.Fatalf("git add: %s %v", out, err)
	}
	diff, err := m.Diff(ctx, th.ID)
	if err != nil || !bytes.Contains([]byte(diff), []byte("+hola")) {
		t.Fatalf("diff %q %v", diff, err)
	}
	if out, _ := workspace.Run(ctx, dir, "branch", "--show-current"); string(bytes.TrimSpace(out)) != "feat/1-prueba" {
		t.Fatalf("branch %q", out)
	}
}

func TestAskWaitsForTheAnswer(t *testing.T) {
	m, _ := manager(t)
	ctx := context.Background()
	th, err := registerTestThread(ctx, m, data.Thread{Provider: "replay", Title: "Pregunta"})
	if err != nil {
		t.Fatal(err)
	}
	got := make(chan [][]string, 1)
	go func() {
		a, err := m.Ask(ctx, th.ID, []Question{{Question: "¿Seguimos?", Options: []Option{{Label: "Sí"}, {Label: "No"}}}})
		if err != nil {
			t.Error(err)
		}
		got <- a
	}()
	req := pendingRequest(t, m, th.ID)
	if err := m.Answer(ctx, th.ID, req.ID, [][]string{{"Sí"}}); err != nil {
		t.Fatal(err)
	}
	if a := receive(t, got); len(a) != 1 || len(a[0]) != 1 || a[0][0] != "Sí" {
		t.Fatalf("answers = %v", a)
	}
	assertNoRequests(t, m, th.ID)
}

// An ask_user call the agent gave up on (its call timed out on the client side)
// resolves the synchronous request and preserves the question as an open async
// question so the user can still answer it later.
func TestWithdrawnAskPersistsAsAsyncQuestion(t *testing.T) {
	m, _ := manager(t)
	ctx := context.Background()
	th, err := registerTestThread(ctx, m, data.Thread{Provider: "replay", Title: "Pregunta"})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := m.Ask(ctx, th.ID, []Question{{Question: "¿Seguimos?"}})
		done <- err
	}()
	pendingRequest(t, m, th.ID)
	m.withdrawAsks(th.ID)
	if err := receive(t, done); !errors.Is(err, errAskWithdrawn) {
		t.Fatalf("err = %v", err)
	}
	assertNoRequests(t, m, th.ID)
	qs, err := m.questionsWhere(ctx, `thread_id = ? AND state = ?`, th.ID, questionOpen)
	if err != nil {
		t.Fatal(err)
	}
	if len(qs) != 1 || len(qs[0].Questions) != 1 || qs[0].Questions[0].Question != "¿Seguimos?" {
		t.Fatalf("expected 1 preserved open async question, got %+v", qs)
	}
}

func TestIsDoryAsk(t *testing.T) {
	cases := []struct {
		name string
		tool *ToolCall
		want bool
	}{
		{"nil", nil, false},
		{"claude mcp", &ToolCall{Kind: "mcp", Server: "dory", Tool: "ask_user", Name: "mcp__dory__ask_user"}, true},
		{"codex mcp", &ToolCall{Kind: "mcp", Server: "dory", Tool: "ask_user", Name: "ask_user"}, true},
		{"opencode", &ToolCall{Kind: "other", Name: "dory_ask_user"}, true},
		{"colon prefix", &ToolCall{Kind: "other", Name: "dory:ask_user"}, true},
		{"slash prefix", &ToolCall{Kind: "other", Name: "dory/ask_user"}, true},
		{"other tool", &ToolCall{Kind: "mcp", Server: "dory", Tool: "save_task", Name: "mcp__dory__save_task"}, false},
	}
	for _, tc := range cases {
		if got := isDoryAsk(tc.tool); got != tc.want {
			t.Errorf("%s: isDoryAsk = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func testNodeState(t *testing.T) *nodestate.Store {
	t.Helper()
	db, err := localdb.Open(context.Background(), ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return nodestate.New(db)
}

func registerTestThread(ctx context.Context, m *Manager, thread data.Thread) (data.Thread, error) {
	thread.ID, thread.NodeID = data.NewThreadID(), m.node
	return m.Register(ctx, thread, "", "")
}
