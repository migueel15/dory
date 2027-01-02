package runtime

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/harness"
)

// holder is a provider whose turn runs until the test releases it. With
// deliver set its session also takes answers while it runs.
type holder struct {
	release chan struct{}
	deliver chan harness.DeliveryStatus
	got     chan harness.AsyncAnswer
}

func (holder) Info() harness.Info                      { return harness.Info{ID: "holder"} }
func (holder) Detect(context.Context) Status           { return Status{ID: "holder", Installed: true} }
func (holder) Usage(context.Context) ([]Window, error) { return nil, ErrNoUsage }
func (h holder) Start(ctx context.Context, _ Turn) (Session, error) {
	events := make(chan Event, 1)
	go func() {
		defer close(events)
		select {
		case <-h.release:
			events <- harness.TurnEnded{Reason: harness.Completed}
		case <-ctx.Done():
		}
	}()
	s := adapt(events, func(string, [][]string) error { return ErrNoRequest })
	if h.deliver != nil {
		return steerable{s, h}, nil
	}
	return s, nil
}

type steerable struct {
	Session
	h holder
}

func (s steerable) DeliverAsyncAnswer(_ context.Context, a harness.AsyncAnswer) harness.DeliveryStatus {
	s.h.got <- a
	return <-s.h.deliver
}

func startHolder(t *testing.T, h holder) (*Manager, *data.Store, string, string) {
	t.Helper()
	ctx := context.Background()
	m, store := manager(t)
	m.registry.Register(h)
	th, _ := registerTestThread(ctx, m, data.Thread{Provider: "holder"})
	if err := m.Send(ctx, th.ID, "empieza"); err != nil {
		t.Fatal(err)
	}
	wait(t, store, th.ID, "working")
	id, err := m.AskAsync(ctx, th.ID, []Question{{Question: "¿Resolución?", Options: []harness.Option{{Label: "1080p"}, {Label: "1440p"}}}})
	if err != nil {
		t.Fatal(err)
	}
	return m, store, th.ID, id
}

func state(t *testing.T, m *Manager, thread, id string) string {
	t.Helper()
	q, err := m.question(context.Background(), thread, id)
	if err != nil {
		t.Fatal(err)
	}
	return q.State
}

func TestAsyncQuestionDoesNotWaitAndQueuesItsAnswer(t *testing.T) {
	ctx := context.Background()
	h := holder{release: make(chan struct{})}
	m, store, thread, id := startHolder(t, h)
	assertNoRequests(t, m, thread)
	wait(t, store, thread, "working")

	if err := m.Answer(ctx, thread, id, [][]string{{""}}); err == nil {
		t.Fatal("an empty answer was taken")
	}
	answer := [][]string{{"1440p"}}
	if err := m.Answer(ctx, thread, id, answer); err != nil {
		t.Fatal(err)
	}
	queue := m.Queue(thread)
	if len(queue) != 1 || queue[0].Question != id || state(t, m, thread, id) != questionQueued {
		t.Fatalf("queue: %+v", queue)
	}
	// The same answer again is not a second delivery; another one conflicts.
	if err := m.Answer(ctx, thread, id, answer); err != nil || len(m.Queue(thread)) != 1 {
		t.Fatalf("repeat: %v", err)
	}
	if err := m.Answer(ctx, thread, id, [][]string{{"1080p"}}); !errors.Is(err, errAnswered) {
		t.Fatalf("conflict: %v", err)
	}
	if err := m.EditQueued(ctx, thread, queue[0].RunID, "otra cosa"); err == nil {
		t.Fatal("a queued answer was edited")
	}
	if err := m.Interrupt(ctx, thread); err != nil {
		t.Fatal(err)
	}
	wait(t, store, thread, "idle")
	if got := state(t, m, thread, id); got != questionCancelled || len(m.Queue(thread)) != 0 {
		t.Fatalf("after interrupt: %s", got)
	}
}

func TestAsyncAnswerGoesIntoTheRunningTurn(t *testing.T) {
	ctx := context.Background()
	h := holder{release: make(chan struct{}), deliver: make(chan harness.DeliveryStatus, 1), got: make(chan harness.AsyncAnswer, 1)}
	m, store, thread, id := startHolder(t, h)
	if err := m.Answer(ctx, thread, id, [][]string{{"1440p"}}); err != nil {
		t.Fatal(err)
	}
	a := receive(t, h.got)
	if a.Native || len(a.Questions) != 1 || len(a.Questions[0].Answer) != 1 || a.Questions[0].Answer[0] != "1440p" {
		t.Fatalf("delivery: %+v", a)
	}
	updates, stop := m.Subscribe(thread)
	defer stop()
	h.deliver <- harness.DeliveryAdmitted
	for {
		u := receive(t, updates)
		if u.Message != nil && u.Message.Status == questionDelivered {
			break
		}
	}
	close(h.release)
	wait(t, store, thread, "idle")
	msgs, _ := m.Messages(ctx, thread)
	users := 0
	for _, msg := range msgs {
		if msg.Role == "user" {
			users++
		}
	}
	if users != 1 || len(m.Queue(thread)) != 0 {
		t.Fatalf("an extra turn: %+v", msgs)
	}
}

func TestAsyncQuestionBelongsToItsThread(t *testing.T) {
	ctx := context.Background()
	h := holder{release: make(chan struct{})}
	m, store, thread, id := startHolder(t, h)
	other, _ := registerTestThread(ctx, m, data.Thread{Provider: "holder"})
	if err := m.Answer(ctx, other.ID, id, [][]string{{"1440p"}}); !errors.Is(err, ErrNoRequest) {
		t.Fatalf("other thread: %v", err)
	}
	close(h.release)
	wait(t, store, thread, "idle")
}

func TestAsyncAnswerAfterTheTurnStartsOne(t *testing.T) {
	ctx := context.Background()
	h := holder{release: make(chan struct{}, 1)}
	m, store, thread, id := startHolder(t, h)
	h.release <- struct{}{}
	wait(t, store, thread, "idle")
	if err := m.Answer(ctx, thread, id, [][]string{{"1440p"}}); err != nil {
		t.Fatal(err)
	}
	wait(t, store, thread, "working")
	h.release <- struct{}{}
	wait(t, store, thread, "idle")
	if got := state(t, m, thread, id); got != questionDelivered {
		t.Fatalf("state: %s", got)
	}
}

// ending is a provider whose second turn ends as told, before any output.
type ending struct {
	holder
	end harness.TurnEnded
}

func (e ending) Start(ctx context.Context, t Turn) (Session, error) {
	if !t.ReportAdmission {
		return e.holder.Start(ctx, t)
	}
	events := make(chan Event, 1)
	events <- e.end
	close(events)
	return adapt(events, func(string, [][]string) error { return ErrNoRequest }), nil
}

func TestStartingATurnIsNotDelivery(t *testing.T) {
	for want, end := range map[string]harness.TurnEnded{
		questionFailed:    {Reason: harness.Failed, NotSent: true},
		questionUncertain: {Reason: harness.Failed},
	} {
		ctx := context.Background()
		h := holder{release: make(chan struct{}, 1)}
		m, store := manager(t)
		m.registry.Register(ending{h, end})
		th, _ := registerTestThread(ctx, m, data.Thread{Provider: "holder"})
		if err := m.Send(ctx, th.ID, "empieza"); err != nil {
			t.Fatal(err)
		}
		wait(t, store, th.ID, "working")
		id, err := m.AskAsync(ctx, th.ID, []Question{{Question: "¿Cuál?"}})
		if err != nil {
			t.Fatal(err)
		}
		h.release <- struct{}{}
		wait(t, store, th.ID, "idle")
		if err := m.Answer(ctx, th.ID, id, [][]string{{"A"}}); err != nil {
			t.Fatal(err)
		}
		wait(t, store, th.ID, "error")
		if got := state(t, m, th.ID, id); got != want {
			t.Errorf("state %s, want %s", got, want)
		}
	}
}

func TestAnswerStaysQueuedWhenItCannotLeaveTheQueue(t *testing.T) {
	for name, busy := range map[string]bool{"after the turn": true, "idle thread": false} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			h := holder{release: make(chan struct{}, 1)}
			m, store, thread, id := startHolder(t, h)
			// Storing the queue deletes its rows: that write now fails once
			// there is one, while adding the first entry still works.
			block := func() {
				if _, err := m.db.ExecContext(ctx, `CREATE TRIGGER block_queue BEFORE DELETE ON thread_queue BEGIN SELECT RAISE(ABORT, 'no'); END`); err != nil {
					t.Fatal(err)
				}
			}
			if !busy {
				h.release <- struct{}{}
				wait(t, store, thread, "idle")
				block()
			}
			if err := m.Answer(ctx, thread, id, [][]string{{"1440p"}}); err != nil {
				t.Fatal(err)
			}
			if busy {
				block()
				h.release <- struct{}{}
				wait(t, store, thread, "idle")
			}
			queue := m.Queue(thread)
			if len(queue) != 1 || queue[0].Question != id || m.Running(thread) || state(t, m, thread, id) != questionQueued {
				t.Fatalf("queue %+v, state %s", queue, state(t, m, thread, id))
			}
			if _, err := m.db.ExecContext(ctx, `DROP TRIGGER block_queue`); err != nil {
				t.Fatal(err)
			}
			if err := m.SteerQueued(ctx, thread, queue[0].RunID); err != nil {
				t.Fatal(err)
			}
			h.release <- struct{}{}
			wait(t, store, thread, "idle")
			if got := state(t, m, thread, id); got != questionDelivered || len(m.Queue(thread)) != 0 {
				t.Fatalf("state %s", got)
			}
		})
	}
}

func TestCancelledAnswerIsNeverSent(t *testing.T) {
	ctx := context.Background()
	h := holder{release: make(chan struct{}, 1)}
	m, store, thread, id := startHolder(t, h)
	if err := m.Answer(ctx, thread, id, [][]string{{"1440p"}}); err != nil {
		t.Fatal(err)
	}
	run := m.Queue(thread)[0].RunID
	restart := func() {
		m.runnersMu.Lock()
		delete(m.runners, thread)
		m.runnersMu.Unlock()
		if err := m.recoverQuestions(ctx); err != nil {
			t.Fatal(err)
		}
		m.loadQueues(ctx)
	}
	exec := func(query string, args ...any) {
		if _, err := m.db.ExecContext(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`CREATE TRIGGER block_queue BEFORE DELETE ON thread_queue BEGIN SELECT RAISE(ABORT, 'no'); END`)
	if err := m.CancelQueued(ctx, thread, run); err == nil {
		t.Fatal("cancel was confirmed")
	}
	if err := m.Interrupt(ctx, thread); err == nil {
		t.Fatal("interrupt confirmed the cancellation")
	}
	wait(t, store, thread, "idle")
	if state(t, m, thread, id) != questionQueued || len(m.Queue(thread)) != 1 || m.Running(thread) {
		t.Fatalf("state %s, queue %+v", state(t, m, thread, id), m.Queue(thread))
	}
	restart()
	if state(t, m, thread, id) != questionQueued || len(m.Queue(thread)) != 1 {
		t.Fatalf("after restart: %s", state(t, m, thread, id))
	}
	exec(`DROP TRIGGER block_queue`)
	if err := m.CancelQueued(ctx, thread, run); err != nil {
		t.Fatal(err)
	}
	// A row left behind by an older half-done cancellation.
	exec(`INSERT INTO thread_queue(thread_id, run_id, position, text, files, sender_thread_id, created_at, question_id) VALUES (?, ?, 0, 'x', 'null', '', '', ?)`, thread, run, id)
	restart()
	if len(m.Queue(thread)) != 0 || state(t, m, thread, id) != questionCancelled {
		t.Fatalf("stale entry came back: %+v", m.Queue(thread))
	}
	if err := m.SteerQueued(ctx, thread, run); err == nil || m.Running(thread) {
		t.Fatal("a cancelled answer was sent")
	}
}

func TestRewoundQuestionsDoNotComeBack(t *testing.T) {
	ctx := context.Background()
	h := holder{release: make(chan struct{}, 1)}
	m, store, thread, queued := startHolder(t, h)
	open, err := m.AskAsync(ctx, thread, []Question{{Question: "¿Formato?"}})
	if err != nil {
		t.Fatal(err)
	}
	if err := m.Answer(ctx, thread, queued, [][]string{{"1440p"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.db.ExecContext(ctx, `DELETE FROM thread_messages WHERE thread_id = ? AND role = ?`, thread, asyncQuestionRole); err != nil {
		t.Fatal(err)
	}
	if err := m.do(thread, &command{kind: cmdDropRewound, ctx: ctx}).err; err != nil {
		t.Fatal(err)
	}
	h.release <- struct{}{}
	wait(t, store, thread, "idle")
	var cards int
	if err := m.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM thread_messages WHERE thread_id = ? AND role = ?`, thread, asyncQuestionRole).Scan(&cards); err != nil {
		t.Fatal(err)
	}
	if cards != 0 || len(m.Queue(thread)) != 0 || m.Running(thread) {
		t.Fatalf("%d cards, queue %+v", cards, m.Queue(thread))
	}
	for _, id := range []string{queued, open} {
		if got := state(t, m, thread, id); got != questionCancelled {
			t.Fatalf("state %s", got)
		}
	}
}

func TestCancelAsyncQuestionAndPendingCount(t *testing.T) {
	ctx := context.Background()
	h := holder{release: make(chan struct{}, 1)}
	m, store, thread, q1 := startHolder(t, h)
	var notifiedThread, notifiedQuestion string
	m.OnQuestionAsked = func(tid, qid string) {
		notifiedThread, notifiedQuestion = tid, qid
	}
	q2, err := m.AskAsync(ctx, thread, []Question{{Question: "¿Color?", Header: "Tema"}})
	if err != nil {
		t.Fatal(err)
	}
	if notifiedThread != thread || notifiedQuestion != q2 {
		t.Fatalf("expected OnQuestionAsked(%s, %s), got (%s, %s)", thread, q2, notifiedThread, notifiedQuestion)
	}
	pending, err := m.PendingRequests(ctx, thread)
	if err != nil {
		t.Fatal(err)
	}
	if len(pending) != 2 || pending[0].ID != q1 || pending[1].ID != q2 {
		t.Fatalf("expected both open questions, got %+v", pending)
	}
	if pending[1].Kind != "question" || pending[1].ThreadID != thread || len(pending[1].Questions) != 1 || pending[1].Questions[0].Question != "¿Color?" || pending[1].Questions[0].Header != "Tema" {
		t.Fatalf("unexpected question text: %+v", pending[1])
	}
	if _, err := m.db.ExecContext(ctx, `UPDATE thread_questions SET state = ? WHERE id = ?`, questionFailed, q2); err != nil {
		t.Fatal(err)
	}
	pending, err = m.PendingRequests(ctx, thread)
	if err != nil || len(pending) != 2 {
		t.Fatalf("failed question should stay pending: %+v %v", pending, err)
	}
	th, err := store.Threads().Get(ctx, thread)
	if err != nil {
		t.Fatal(err)
	}
	if th.PendingQuestions != 2 {
		t.Fatalf("expected 2 pending questions, got %d", th.PendingQuestions)
	}
	if err := m.CancelQuestion(ctx, thread, q2, nil); err != nil {
		t.Fatal(err)
	}
	if got := state(t, m, thread, q2); got != questionCancelled {
		t.Fatalf("expected cancelled, got %s", got)
	}
	th, err = store.Threads().Get(ctx, thread)
	if err != nil {
		t.Fatal(err)
	}
	if th.PendingQuestions != 1 {
		t.Fatalf("expected 1 pending question after cancel, got %d", th.PendingQuestions)
	}
	if err := m.CancelQuestion(ctx, thread, q1, nil); err != nil {
		t.Fatal(err)
	}
	th, err = store.Threads().Get(ctx, thread)
	if err != nil {
		t.Fatal(err)
	}
	if th.PendingQuestions != 0 {
		t.Fatalf("expected 0 pending questions after cancelling all, got %d", th.PendingQuestions)
	}
	h.release <- struct{}{}
	wait(t, store, thread, "idle")
}

func TestPendingRequestsCombinesBlockingAndAsync(t *testing.T) {
	ctx := context.Background()
	m, _ := manager(t)
	th, err := registerTestThread(ctx, m, data.Thread{Provider: "replay"})
	if err != nil {
		t.Fatal(err)
	}
	const ts = "2027-01-01T00:00:00Z"
	if _, err := m.db.ExecContext(ctx, `INSERT INTO thread_requests(id, thread_id, kind, message_id, questions, created_at) VALUES ('req-1', ?, 'question', 'm-1', ?, ?)`,
		th.ID, `[{"question":"¿Confirmas?"}]`, ts); err != nil {
		t.Fatal(err)
	}
	if _, err := m.db.ExecContext(ctx, `INSERT INTO thread_questions(id, thread_id, message_id, source, questions, state, created_at, updated_at) VALUES ('ask-1', ?, 'm-2', 'mcp', ?, 'open', ?, ?)`,
		th.ID, `[{"question":"¿Formato?"}]`, "2027-01-01T00:00:01Z", "2027-01-01T00:00:01Z"); err != nil {
		t.Fatal(err)
	}
	reqs, err := m.PendingRequests(ctx, th.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(reqs) != 2 || reqs[0].ID != "req-1" || reqs[0].Questions[0].Question != "¿Confirmas?" ||
		reqs[1].ID != "ask-1" || reqs[1].Kind != "question" || reqs[1].Questions[0].Question != "¿Formato?" {
		t.Fatalf("unexpected combined requests: %+v", reqs)
	}

	// The same question converted from blocking to async before the read is
	// returned once, not twice.
	tx, err := m.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM thread_requests WHERE id = 'req-1'`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM thread_questions WHERE id = 'ask-1'`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO thread_requests(id, thread_id, kind, message_id, questions, created_at) VALUES ('req-2', ?, 'question', 'm-3', ?, ?)`,
		th.ID, `[{"question":"¿Convertida?"}]`, ts); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	tx, err = m.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM thread_requests WHERE id = 'req-2'`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO thread_questions(id, thread_id, message_id, source, questions, state, created_at, updated_at) VALUES ('ask-2', ?, 'm-3', 'mcp', ?, 'open', ?, ?)`,
		th.ID, `[{"question":"¿Convertida?"}]`, ts, ts); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	reqs, err = m.PendingRequests(ctx, th.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(reqs) != 1 || reqs[0].ID != "ask-2" || reqs[0].Questions[0].Question != "¿Convertida?" {
		t.Fatalf("converted question duplicated: %+v", reqs)
	}
}

func TestPendingRequestsConversionSnapshot(t *testing.T) {
	ctx := context.Background()
	m, _ := manager(t)
	th, err := registerTestThread(ctx, m, data.Thread{Provider: "replay"})
	if err != nil {
		t.Fatal(err)
	}
	const ts = "2027-01-01T00:00:00Z"
	const question = `[{"question":"¿Compartida?"}]`
	if _, err := m.db.ExecContext(ctx, `INSERT INTO thread_requests(id, thread_id, kind, message_id, questions, created_at) VALUES ('req-live', ?, 'question', '', ?, ?)`,
		th.ID, question, ts); err != nil {
		t.Fatal(err)
	}
	stop := make(chan struct{})
	errs := make(chan error, 1)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		async := false
		for {
			select {
			case <-stop:
				return
			default:
			}
			tx, err := m.db.BeginTx(ctx, nil)
			if err != nil {
				errs <- err
				return
			}
			_, err1 := tx.ExecContext(ctx, `DELETE FROM thread_requests WHERE thread_id = ?`, th.ID)
			_, err2 := tx.ExecContext(ctx, `DELETE FROM thread_questions WHERE thread_id = ?`, th.ID)
			var err3 error
			if async {
				_, err3 = tx.ExecContext(ctx, `INSERT INTO thread_questions(id, thread_id, message_id, source, questions, state, created_at, updated_at) VALUES ('ask-live', ?, 'ask-live', 'mcp', ?, 'open', ?, ?)`,
					th.ID, question, ts, ts)
			} else {
				_, err3 = tx.ExecContext(ctx, `INSERT INTO thread_requests(id, thread_id, kind, message_id, questions, created_at) VALUES ('req-live', ?, 'question', '', ?, ?)`,
					th.ID, question, ts)
			}
			if err1 != nil || err2 != nil || err3 != nil {
				_ = tx.Rollback()
				if err := errors.Join(err1, err2, err3); err != nil {
					errs <- err
				}
				return
			}
			if err := tx.Commit(); err != nil {
				errs <- err
				return
			}
			async = !async
		}
	}()
	for range 50 {
		reqs, err := m.PendingRequests(ctx, th.ID)
		if err != nil {
			close(stop)
			wg.Wait()
			t.Fatal(err)
		}
		if len(reqs) != 1 || len(reqs[0].Questions) != 1 || reqs[0].Questions[0].Question != "¿Compartida?" {
			close(stop)
			wg.Wait()
			t.Fatalf("expected one consistent request, got %+v", reqs)
		}
		time.Sleep(time.Millisecond)
	}
	close(stop)
	wg.Wait()
	select {
	case err := <-errs:
		t.Fatal(err)
	default:
	}
}
