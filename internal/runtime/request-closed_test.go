package runtime

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/harness"
)

// closer opens a request and lets the test drive what follows.
type closer struct {
	asker
	events  chan Event
	respond func(string, [][]string) error
}

func (c closer) Start(context.Context, Turn) (Session, error) {
	c.events <- harness.RequestOpened{Request: Request{ID: "req-1", Kind: "question", Questions: []Question{{Question: "¿Buscar?"}}}}
	return adapt(c.events, c.respond), nil
}

func startCloserWithCleanup(t *testing.T, respond func(string, [][]string) error) (*Manager, *data.Store, chan Event, string, func()) {
	t.Helper()
	ctx := context.Background()
	m, store := manager(t, 0)
	events := make(chan Event, 8)
	m.registry.Register(closer{events: events, respond: respond})
	th, _ := registerTestThread(ctx, m, data.Thread{Provider: "asker"})
	if err := m.Send(ctx, th.ID, "busca"); err != nil {
		t.Fatal(err)
	}
	wait(t, store, th.ID, "waiting")
	var once sync.Once
	end := func() {
		once.Do(func() {
			events <- harness.TurnEnded{Reason: harness.Completed}
			close(events)
			wait(t, store, th.ID, "idle")
		})
	}
	t.Cleanup(end)
	return m, store, events, th.ID, end
}

func startCloser(t *testing.T, respond func(string, [][]string) error) (*Manager, *data.Store, chan Event, string) {
	t.Helper()
	m, store, events, id, _ := startCloserWithCleanup(t, respond)
	return m, store, events, id
}

func TestManagerDropsRequestClosedByHarness(t *testing.T) {
	ctx := context.Background()
	m, store, events, id := startCloser(t, nil)
	events <- harness.RequestClosed{ID: "req-1"}
	wait(t, store, id, "working")
	if reqs, err := m.Requests(ctx, id); err != nil || len(reqs) != 0 {
		t.Fatalf("requests left: %+v %v", reqs, err)
	}
	if err := m.Answer(ctx, id, "req-1", nil); !errors.Is(err, ErrNoRequest) {
		t.Fatalf("closed request: %v", err)
	}
}

// A close that arrives after the turn ended drops its row and emits the
// resolved event, but must not set a thread with no turn to working.
func TestManagerIgnoresLateRequestClosedAfterTurnEnded(t *testing.T) {
	ctx := context.Background()
	m, store, _, id, end := startCloserWithCleanup(t, nil)
	var run string
	if err := m.db.QueryRowContext(ctx, `SELECT run_id FROM thread_events WHERE thread_id = ? AND type = ?`, id, EventTurnStarted).Scan(&run); err != nil {
		t.Fatal(err)
	}
	end()
	if _, err := m.db.ExecContext(ctx, `INSERT INTO thread_requests(id, thread_id, kind, message_id, questions, created_at) VALUES (?, ?, 'question', '', '[]', ?)`, "late", id, now()); err != nil {
		t.Fatal(err)
	}
	if res := m.do(id, &command{kind: cmdRequestClosed, ctx: ctx, req: "late", run: run}); res.err != nil {
		t.Fatal(res.err)
	}
	th, err := store.Threads().Get(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if th.Status != "idle" {
		t.Fatalf("late close changed status to %q", th.Status)
	}
	if reqs, _ := m.Requests(ctx, id); len(reqs) != 0 {
		t.Fatalf("requests left: %+v", reqs)
	}
}

// A newer pending request keeps the thread waiting when another is resolved.
func TestManagerResolvingKeepsWaitingForAnotherRequest(t *testing.T) {
	ctx := context.Background()
	m, store, _, id := startCloser(t, func(string, [][]string) error { return nil })
	m.request(ctx, id, Request{ID: "req-2", Kind: "question", Questions: []Question{{Question: "¿Seguir?"}}})
	if err := m.Answer(ctx, id, "req-1", [][]string{{"Sí"}}); err != nil {
		t.Fatal(err)
	}
	th, err := store.Threads().Get(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if th.Status != "waiting" {
		t.Fatalf("status = %q, want waiting", th.Status)
	}
	reqs, err := m.Requests(ctx, id)
	if err != nil || len(reqs) != 1 || reqs[0].ID != "req-2" {
		t.Fatalf("requests = %+v %v", reqs, err)
	}
}

func TestManagerKeepsRequestOnTransientFailure(t *testing.T) {
	ctx := context.Background()
	fail := errors.New("connection reset")
	m, store, _, id := startCloser(t, func(string, [][]string) error {
		err := fail
		fail = ErrNoRequest
		return err
	})
	if err := m.Answer(ctx, id, "req-1", nil); err == nil || errors.Is(err, ErrNoRequest) {
		t.Fatalf("transient failure: %v", err)
	}
	if reqs, _ := m.Requests(ctx, id); len(reqs) != 1 {
		t.Fatalf("the request must stay: %+v", reqs)
	}
	// The harness lost it: the card goes and the client is told.
	if err := m.Answer(ctx, id, "req-1", nil); !errors.Is(err, ErrNoRequest) {
		t.Fatalf("gone request: %v", err)
	}
	wait(t, store, id, "working")
	if reqs, _ := m.Requests(ctx, id); len(reqs) != 0 {
		t.Fatalf("requests left: %+v", reqs)
	}
}

// A lookup failure must reach the client instead of looking like a gone
// request, which would make it stop retrying.
func TestManagerAnswerPropagatesRequestLookupError(t *testing.T) {
	ctx := context.Background()
	m, _, _, id := startCloser(t, func(string, [][]string) error { return nil })
	if _, err := m.db.ExecContext(ctx, `DROP TABLE thread_requests`); err != nil {
		t.Fatal(err)
	}
	err := m.Answer(ctx, id, "req-1", nil)
	if err == nil || errors.Is(err, ErrNoRequest) {
		t.Fatalf("answer lookup error = %v", err)
	}
}

func TestPendingReturnsContextError(t *testing.T) {
	ctx := context.Background()
	m, _, _, id := startCloser(t, nil)
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := m.pending(cancelled, id, "req-1"); !errors.Is(err, context.Canceled) {
		t.Fatalf("pending error = %v", err)
	}
}
