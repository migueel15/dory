package runtime

import (
	"context"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
)

func waitCond(t *testing.T, timeout time.Duration, fn func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if fn() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("condition not met before timeout")
}

func TestRunnerSyncFailedRetryAndContinue(t *testing.T) {
	ctx := t.Context()
	m, _ := manager(t)
	p := scriptedProvider(m, 3)
	th, err := registerTestThread(ctx, m, data.Thread{Provider: p.id, Model: "haiku"})
	if err != nil {
		t.Fatal(err)
	}

	var attempts atomic.Int32
	var sawSkipSync atomic.Bool
	prepare := func(pctx context.Context) error {
		n := attempts.Add(1)
		if SkipSyncFromContext(pctx) {
			sawSkipSync.Store(true)
			return nil
		}
		if n == 1 {
			return apperr.New(apperr.SyncFailed, "fetch failed").With("branch", "main").With("detail", "offline")
		}
		return nil
	}

	if err := m.SendAsync(ctx, th.ID, "primer mensaje", prepare); err != nil {
		t.Fatalf("SendAsync: %v", err)
	}
	waitCond(t, 3*time.Second, func() bool {
		return m.BlockedReason(th.ID) == "sync_failed"
	})
	select {
	case turn := <-p.turns:
		t.Fatalf("harness should not have been called after sync_failed, got %+v", turn)
	default:
	}
	detail, branch := m.BlockedDetail(th.ID)
	if detail != "offline" || branch != "main" {
		t.Fatalf("blocked detail/branch = (%q, %q), want (offline, main)", detail, branch)
	}
	// Enqueue a second message while blocked; it must stay queued behind the first.
	if err := m.Send(ctx, th.ID, "segundo mensaje"); err != nil {
		t.Fatalf("Send while blocked: %v", err)
	}
	q := m.Queue(th.ID)
	if len(q) != 2 || q[0].Text != "primer mensaje" || q[1].Text != "segundo mensaje" {
		t.Fatalf("queue = %+v, want [primer mensaje, segundo mensaje]", q)
	}

	// Retry (skip_sync=false) succeeds on attempt 2 and drains both messages in order.
	if _, err := m.ResumeWithOptions(ctx, th.ID, ResumeOptions{SkipSync: false}); err != nil {
		t.Fatalf("Resume: %v", err)
	}
	for _, want := range []string{"primer mensaje", "segundo mensaje"} {
		turn := receive(t, p.turns)
		if turn.Text != want {
			t.Fatalf("turn = %q, want %q", turn.Text, want)
		}
		end(receive(t, p.ends))
	}
	settled(t, m, th.ID)
	if sawSkipSync.Load() {
		t.Fatalf("Retry should not set SkipSync")
	}
	// Original message must appear only once in thread_messages.
	msgs, err := m.Messages(ctx, th.ID)
	if err != nil {
		t.Fatal(err)
	}
	var userTexts []string
	for _, msg := range msgs {
		if msg.Role == "user" {
			userTexts = append(userTexts, msg.Text)
		}
	}
	if len(userTexts) != 2 || userTexts[0] != "primer mensaje" || userTexts[1] != "segundo mensaje" {
		t.Fatalf("user messages = %v, want [primer mensaje, segundo mensaje]", userTexts)
	}
}

func TestRunnerSyncFailedContinueWithoutSync(t *testing.T) {
	ctx := t.Context()
	m, _ := manager(t)
	p := scriptedProvider(m, 2)
	th, err := registerTestThread(ctx, m, data.Thread{Provider: p.id, Model: "haiku"})
	if err != nil {
		t.Fatal(err)
	}

	prepare := func(pctx context.Context) error {
		if SkipSyncFromContext(pctx) {
			return nil
		}
		return apperr.New(apperr.SyncFailed, "fetch failed").With("branch", "main").With("detail", "offline")
	}

	if err := m.SendAsync(ctx, th.ID, "hola", prepare); err != nil {
		t.Fatalf("SendAsync: %v", err)
	}
	waitCond(t, 3*time.Second, func() bool {
		return m.BlockedReason(th.ID) == "sync_failed"
	})

	if _, err := m.ResumeWithOptions(ctx, th.ID, ResumeOptions{SkipSync: true}); err != nil {
		t.Fatalf("Resume skip_sync: %v", err)
	}
	turn := receive(t, p.turns)
	if turn.Text != "hola" {
		t.Fatalf("turn = %q, want hola", turn.Text)
	}
	end(receive(t, p.ends))
	settled(t, m, th.ID)
	if m.BlockedReason(th.ID) != "" {
		t.Fatalf("blocked_reason = %q, want empty", m.BlockedReason(th.ID))
	}
}

func TestRunnerInterruptDuringSync(t *testing.T) {
	ctx := t.Context()
	m, _ := manager(t)
	p := scriptedProvider(m, 1)
	th, err := registerTestThread(ctx, m, data.Thread{Provider: p.id, Model: "haiku"})
	if err != nil {
		t.Fatal(err)
	}

	started := make(chan struct{})
	prepare := func(pctx context.Context) error {
		ReportPrepPhase(pctx, "syncing", "main")
		close(started)
		<-pctx.Done()
		return pctx.Err()
	}

	if err := m.SendAsync(ctx, th.ID, "hola", prepare); err != nil {
		t.Fatalf("SendAsync: %v", err)
	}
	<-started
	waitCond(t, 2*time.Second, func() bool {
		ph, br := m.PrepPhase(th.ID)
		return ph == "syncing" && br == "main"
	})
	if err := m.Interrupt(ctx, th.ID); err != nil {
		t.Fatalf("Interrupt: %v", err)
	}
	settled(t, m, th.ID)
	select {
	case turn := <-p.turns:
		t.Fatalf("harness should not start after interrupt during sync, got %+v", turn)
	default:
	}
}

func TestRunnerRestartWithMissingWorktreeRefusesToStart(t *testing.T) {
	ctx := t.Context()
	m, _ := manager(t)
	p := scriptedProvider(m, 1)
	missingDir := filepath.Join(t.TempDir(), "does-not-exist")
	_ = os.RemoveAll(missingDir)
	th, err := m.Register(ctx, data.Thread{ID: data.NewThreadID(), NodeID: "n1", Provider: p.id, Model: "haiku", Mode: "code"}, missingDir, "main")
	if err != nil {
		t.Fatal(err)
	}

	if err := m.Send(ctx, th.ID, "hola"); err == nil {
		t.Fatalf("Send on missing worktree should fail, got nil")
	}
	select {
	case turn := <-p.turns:
		t.Fatalf("harness must never start when worktree does not exist, got %+v", turn)
	default:
	}
}
