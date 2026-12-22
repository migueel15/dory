package runtime

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/harness"
)

func scriptedProvider(m *Manager, turns int) capturedProvider {
	p := capturedProvider{"claude", make(chan Turn, turns), make(chan chan Event, turns)}
	m.registry.Register(p)
	return p
}

func end(events chan Event) {
	events <- harness.TurnEnded{Reason: harness.Completed}
	close(events)
}

func sendMessages(t *testing.T, m *Manager, id string, texts ...string) {
	t.Helper()
	for _, text := range texts {
		if err := m.Send(t.Context(), id, text); err != nil {
			t.Fatalf("send %q: %v", text, err)
		}
	}
}

func TestRunnerQueuesAndDrainsInOrder(t *testing.T) {
	ctx := context.Background()
	m, store := manager(t)
	p := scriptedProvider(m, 3)
	th, _ := registerTestThread(ctx, m, data.Thread{Provider: p.id, Model: "haiku"})
	sendMessages(t, m, th.ID, "uno", "dos", "tres")
	if q := m.Queue(th.ID); len(q) != 2 || q[0].Text != "dos" {
		t.Fatalf("queue %+v", q)
	}
	if !m.Running(th.ID) || m.Active() != 1 {
		t.Fatal("not running")
	}
	if err := m.Clear(ctx, th.ID); !errors.Is(err, ErrBusy) {
		t.Fatalf("clear while running: %v", err)
	}
	for _, want := range []string{"uno", "dos", "tres"} {
		turn := receive(t, p.turns)
		if turn.Text != want {
			t.Fatalf("turn %q, want %q", turn.Text, want)
		}
		end(receive(t, p.ends))
	}
	settled(t, m, th.ID)
	wait(t, store, th.ID, "idle")
	if q := m.Queue(th.ID); len(q) != 0 || m.Running(th.ID) {
		t.Fatalf("left queue %+v", q)
	}
}

func TestRunnerSteerRunsChosenMessageAndInterruptDropsQueue(t *testing.T) {
	ctx := context.Background()
	m, _ := manager(t)
	p := scriptedProvider(m, 3)
	th, _ := registerTestThread(ctx, m, data.Thread{Provider: p.id, Model: "haiku"})
	sendMessages(t, m, th.ID, "uno")
	receive(t, p.turns)
	first := receive(t, p.ends)
	sendMessages(t, m, th.ID, "dos", "tres")
	q := m.Queue(th.ID)
	if len(q) != 2 {
		t.Fatalf("queue = %+v", q)
	}
	if err := m.SteerQueued(ctx, th.ID, q[1].RunID); err != nil {
		t.Fatal(err)
	}
	if err := m.SteerQueued(ctx, th.ID, "nada"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown queued: %v", err)
	}
	// The harness ends the stopped turn.
	first <- harness.TurnEnded{Reason: harness.Interrupted}
	close(first)
	if turn := receive(t, p.turns); turn.Text != "tres" {
		t.Fatalf("steered turn %q", turn.Text)
	}
	second := receive(t, p.ends)
	if q := m.Queue(th.ID); len(q) != 1 || q[0].Text != "dos" {
		t.Fatalf("queue %+v", q)
	}
	if err := m.Interrupt(ctx, th.ID); err != nil {
		t.Fatal(err)
	}
	if len(m.Queue(th.ID)) != 0 {
		t.Fatal("interrupt kept the queue")
	}
	second <- harness.TurnEnded{Reason: harness.Interrupted}
	close(second)
	settled(t, m, th.ID)
	if m.Running(th.ID) {
		t.Fatal("still running")
	}
}

func TestRunnerDrainsOnlyMessagesSentAfterLastInterrupt(t *testing.T) {
	for _, editing := range []bool{false, true} {
		t.Run(map[bool]string{false: "send", true: "edit"}[editing], func(t *testing.T) {
			ctx := t.Context()
			m, _ := manager(t)
			p := scriptedProvider(m, 3)
			th, _ := registerTestThread(ctx, m, data.Thread{Provider: p.id, Model: "haiku"})
			sendMessages(t, m, th.ID, "activo", "anterior")
			receive(t, p.turns)
			first := receive(t, p.ends)
			// Hold the provider open until the new messages have arrived.
			if err := m.Interrupt(ctx, th.ID); err != nil {
				t.Fatal(err)
			}
			sendMessages(t, m, th.ID, "descartado")
			if err := m.Interrupt(ctx, th.ID); err != nil {
				t.Fatal(err)
			}
			sendMessages(t, m, th.ID, "uno", "dos")
			queue := m.Queue(th.ID)
			if len(queue) != 2 || queue[0].Text != "uno" || queue[1].Text != "dos" {
				t.Fatalf("queue during stop = %+v", queue)
			}
			if editing {
				if err := m.PauseQueued(ctx, th.ID, queue[0].RunID, true); err != nil {
					t.Fatal(err)
				}
			}
			first <- harness.TurnEnded{Reason: harness.Interrupted}
			close(first)
			if editing {
				settled(t, m, th.ID)
				if err := m.PauseQueued(ctx, th.ID, queue[0].RunID, false); err != nil {
					t.Fatal(err)
				}
			}
			for _, q := range queue {
				if turn := receive(t, p.turns); turn.RunID != q.RunID {
					t.Fatalf("got %q, want %q", turn.Text, q.Text)
				}
				end(receive(t, p.ends))
			}
			settled(t, m, th.ID)
			if q := m.Queue(th.ID); len(q) != 0 {
				t.Fatalf("queue after stop = %+v", q)
			}
		})
	}
}

func TestRunnerKeepsQueueOverRestart(t *testing.T) {
	ctx := context.Background()
	m, store := manager(t)
	p := scriptedProvider(m, 2)
	th, _ := registerTestThread(ctx, m, data.Thread{Provider: p.id, Model: "haiku"})
	sendMessages(t, m, th.ID, "uno")
	receive(t, p.turns)
	receive(t, p.ends)
	sendMessages(t, m, th.ID, "dos")

	// A new manager over the same database is a restarted node.
	m2 := NewManager(m.db, store, m.node, m.dataDir, m.state, nil)
	p2 := scriptedProvider(m2, 2)
	if err := m2.Recover(ctx); err != nil {
		t.Fatal(err)
	}
	if q := m2.Queue(th.ID); len(q) != 1 || q[0].Text != "dos" {
		t.Fatalf("queue after restart %+v", q)
	}
	if m2.Running(th.ID) {
		t.Fatal("queue ran on its own")
	}
	if err := m2.SteerQueued(ctx, th.ID, m2.Queue(th.ID)[0].RunID); err != nil {
		t.Fatal(err)
	}
	if turn := receive(t, p2.turns); turn.Text != "dos" {
		t.Fatalf("turn %q", turn.Text)
	}
	end(receive(t, p2.ends))
	settled(t, m2, th.ID)
	if q := m2.Queue(th.ID); len(q) != 0 {
		t.Fatalf("queue %+v", q)
	}
}

func TestRunnerEndsWhenIdle(t *testing.T) {
	ctx := context.Background()
	m, _ := manager(t)
	m.runnerIdle = 20 * time.Millisecond
	th, _ := registerTestThread(ctx, m, data.Thread{Provider: "replay", Model: "grabacion"})
	if err := m.Interrupt(ctx, th.ID); err != nil {
		t.Fatal(err)
	}
	for range 100 {
		if m.lookup(th.ID) == nil {
			// A later command starts a new actor.
			if err := m.Interrupt(ctx, th.ID); err != nil {
				t.Fatal(err)
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("idle runner did not end")
}

func TestRunnerWaitsForInputWhileAsking(t *testing.T) {
	ctx := context.Background()
	m, store := manager(t)
	m.registry.Register(asker{})
	th, _ := registerTestThread(ctx, m, data.Thread{Provider: "asker"})
	sendMessages(t, m, th.ID, "pregunta")
	wait(t, store, th.ID, "waiting")
	for range 100 {
		if m.view(th.ID).State == stateWaitingInput {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if m.view(th.ID).State != stateWaitingInput {
		t.Fatalf("state %v", m.view(th.ID).State)
	}
	if err := m.Answer(ctx, th.ID, "req-1", [][]string{{"Azul"}}); err != nil {
		t.Fatal(err)
	}
	wait(t, store, th.ID, "idle")
	if err := m.Answer(ctx, th.ID, "req-1", nil); !errors.Is(err, ErrNoRequest) {
		t.Fatalf("answer after the turn: %v", err)
	}
}

// settled waits until the thread has no turn.
func settled(t *testing.T, m *Manager, id string) {
	t.Helper()
	for range 300 {
		if !m.Running(id) {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("turn never ended")
}

// slowProvider holds the start of a turn until gate is closed.
type slowProvider struct {
	capturedProvider
	started chan struct{}
	gate    chan struct{}
}

func (p slowProvider) Start(ctx context.Context, turn Turn) (Session, error) {
	close(p.started)
	<-p.gate
	return p.capturedProvider.Start(ctx, turn)
}

// The harness starts outside the actor: an interrupt does not wait for it,
// and the turn it stopped ends as soon as the harness is up.
func TestRunnerInterruptDoesNotWaitForStart(t *testing.T) {
	ctx := context.Background()
	m, _ := manager(t)
	p := slowProvider{
		capturedProvider: capturedProvider{"claude", make(chan Turn, 1), make(chan chan Event, 1)},
		started:          make(chan struct{}), gate: make(chan struct{}, 1),
	}
	defer close(p.gate)
	m.registry.Register(p)
	th, _ := registerTestThread(ctx, m, data.Thread{Provider: p.id, Model: "haiku"})
	sent := make(chan error, 1)
	go func() { sent <- m.Send(ctx, th.ID, "uno") }()
	select {
	case <-p.started:
	case err := <-sent:
		t.Fatalf("send returned before start: %v", err)
	case <-time.After(3 * time.Second):
		t.Fatal("provider never started")
	}
	interrupted := make(chan error, 1)
	go func() { interrupted <- m.Interrupt(ctx, th.ID) }()
	select {
	case err := <-interrupted:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("interrupt waited for the harness to start")
	}
	p.gate <- struct{}{}
	if err := receive(t, sent); err != nil {
		t.Fatalf("send = %v", err)
	}
	receive(t, p.turns)
	events := receive(t, p.ends)
	events <- harness.TurnEnded{Reason: harness.Interrupted}
	close(events)
	settled(t, m, th.ID)
}

func TestRunnerPauseQueuedWhileEditing(t *testing.T) {
	ctx := context.Background()
	m, _ := manager(t)
	p := scriptedProvider(m, 5)
	th, _ := registerTestThread(ctx, m, data.Thread{Provider: p.id, Model: "haiku"})

	sendMessages(t, m, th.ID, "t0")
	receive(t, p.turns)
	t0End := receive(t, p.ends)

	sendMessages(t, m, th.ID, "m1", "m2", "m3")
	q := m.Queue(th.ID)
	if len(q) != 3 {
		t.Fatalf("queue len = %d, want 3", len(q))
	}

	// Pause m2: m1 can still run, but m2 and everything after it must wait.
	if err := m.PauseQueued(ctx, th.ID, q[1].RunID, true); err != nil {
		t.Fatal(err)
	}

	// Finishing t0 starts m1.
	end(t0End)
	if turn := receive(t, p.turns); turn.Text != "m1" {
		t.Fatalf("turn = %q, want m1", turn.Text)
	}
	m1End := receive(t, p.ends)

	// Finishing m1 leaves the thread idle because m2 is paused.
	end(m1End)
	settled(t, m, th.ID)
	q = m.Queue(th.ID)
	if len(q) != 2 || q[0].Text != "m2" || !q[0].Paused || q[1].Text != "m3" {
		t.Fatalf("queue while paused = %+v", q)
	}

	// A new message sent while the head is paused queues behind m3.
	sendMessages(t, m, th.ID, "m4")
	if m.Running(th.ID) {
		t.Fatal("m4 jumped ahead of paused m2")
	}
	q = m.Queue(th.ID)
	if len(q) != 3 || q[2].Text != "m4" {
		t.Fatalf("queue after m4 = %+v", q)
	}

	// Saving the edit on m2 unpauses it and resumes the queue automatically.
	if err := m.EditQueued(ctx, th.ID, q[0].RunID, "m2-editado"); err != nil {
		t.Fatal(err)
	}
	if turn := receive(t, p.turns); turn.Text != "m2-editado" {
		t.Fatalf("turn = %q, want m2-editado", turn.Text)
	}
	end(receive(t, p.ends))

	if turn := receive(t, p.turns); turn.Text != "m3" {
		t.Fatalf("turn = %q, want m3", turn.Text)
	}
	end(receive(t, p.ends))

	if turn := receive(t, p.turns); turn.Text != "m4" {
		t.Fatalf("turn = %q, want m4", turn.Text)
	}
	end(receive(t, p.ends))

	settled(t, m, th.ID)
	if q := m.Queue(th.ID); len(q) != 0 {
		t.Fatalf("queue after draining = %+v", q)
	}
}

func TestNamedMessageIsSentOnce(t *testing.T) {
	m, store := manager(t)
	p := scriptedProvider(m, 3)
	th, _ := registerTestThread(t.Context(), m, data.Thread{Provider: p.id, Model: "haiku"})
	first := WithMessageID(t.Context(), "11111111-aaaa-bbbb")
	second := WithMessageID(t.Context(), "22222222-aaaa-bbbb")
	send := func(ctx context.Context, text string) {
		t.Helper()
		if err := m.Send(ctx, th.ID, text); err != nil {
			t.Fatal(err)
		}
	}
	send(first, "uno")
	send(first, "uno") // running
	send(second, "dos")
	send(second, "dos") // queued
	if q := m.Queue(th.ID); len(q) != 1 || q[0].Text != "dos" {
		t.Fatalf("queue %+v", q)
	}
	for _, want := range []string{"uno", "dos"} {
		if turn := receive(t, p.turns); turn.Text != want {
			t.Fatalf("turn %q, want %q", turn.Text, want)
		}
		end(receive(t, p.ends))
	}
	settled(t, m, th.ID)
	wait(t, store, th.ID, "idle")
	send(first, "uno") // in the history
	if m.Running(th.ID) || len(m.Queue(th.ID)) != 0 {
		t.Fatal("a delivered message ran again")
	}
}

func TestStopDuringPreparationResumesOnlyWorkspace(t *testing.T) {
	m, _ := manager(t)
	p := scriptedProvider(m, 1)
	th, _ := registerTestThread(t.Context(), m, data.Thread{Provider: p.id, Model: "haiku"})
	started, cancelled, release := make(chan bool, 1), make(chan bool, 1), make(chan bool, 1)
	var attempts int
	prepare := func(ctx context.Context) error {
		attempts++
		if attempts == 1 {
			started <- true
			<-ctx.Done()
			cancelled <- true
			<-release
			return ctx.Err()
		}
		return nil
	}
	defer close(release)
	if err := m.SendAsync(t.Context(), th.ID, "primero", prepare); err != nil {
		t.Fatal(err)
	}
	receive(t, started)
	if err := m.Interrupt(t.Context(), th.ID); err != nil {
		t.Fatal(err)
	}
	receive(t, cancelled)
	sendMessages(t, m, th.ID, "nuevo")
	release <- true
	if turn := receive(t, p.turns); turn.Text != "nuevo" || attempts != 2 {
		t.Fatalf("turn = %q, preparations = %d", turn.Text, attempts)
	}
	end(receive(t, p.ends))
	settled(t, m, th.ID)
}
