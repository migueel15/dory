package runtime

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/harness"
)

// slowDriver can hold the refresh until the caller has read the stale result.
type slowDriver struct {
	calls          *atomic.Int32
	first, refresh <-chan struct{}
}

func (d slowDriver) Info() harness.Info {
	return harness.Info{ID: "slow", Driver: "slow", Name: "Slow"}
}
func (d slowDriver) Detect(context.Context) harness.Status {
	n := d.calls.Add(1)
	if n == 1 && d.first != nil {
		<-d.first
	}
	if n == 2 && d.refresh != nil {
		<-d.refresh
	}
	return harness.Status{Installed: true, Version: string(rune('0' + n))}
}
func (d slowDriver) Start(context.Context, harness.Turn) (harness.Session, error) { return nil, nil }

func TestProvidersServesStaleAndDetectsOnce(t *testing.T) {
	calls := &atomic.Int32{}
	first, refresh := make(chan struct{}), make(chan struct{}, 1)
	defer close(refresh)
	m := NewManager(nil, nil, "n", t.TempDir(), testNodeState(t), nil, slowDriver{calls: calls, first: first, refresh: refresh})
	changed := make(chan struct{}, 1)
	m.OnProvidersChange = func() { changed <- struct{}{} }

	// Concurrent first calls share one detection.
	done := make(chan []Status, 3)
	var ready sync.WaitGroup
	ready.Add(3)
	for range 3 {
		go func() { ready.Done(); done <- m.Providers(context.Background()) }()
	}
	ready.Wait()
	close(first)
	for range 3 {
		if got := receive(t, done); len(got) != 1 || got[0].Version != "1" {
			t.Fatalf("first detection = %+v", got)
		}
	}
	if calls.Load() != 1 {
		t.Fatalf("detections = %d, want 1", calls.Load())
	}

	// A stale answer is served at once while a new detection runs.
	m.mu.Lock()
	m.detectedAt = time.Now().Add(-2 * providersFresh)
	m.mu.Unlock()
	go func() { done <- m.Providers(t.Context()) }()
	if got := receive(t, done); len(got) != 1 || got[0].Version != "1" {
		t.Fatalf("stale detection = %+v", got)
	}
	refresh <- struct{}{}
	select {
	case <-changed:
	case <-time.After(time.Second):
		t.Fatal("no change notice after the background detection")
	}
	if got := m.Providers(context.Background()); len(got) != 1 || got[0].Version != "2" {
		t.Fatalf("after refresh = %+v", got)
	}
}

func TestProvidersKeepsDisabledUntilTurnedOn(t *testing.T) {
	ctx := context.Background()
	calls := &atomic.Int32{}
	m := NewManager(nil, nil, "n", t.TempDir(), testNodeState(t), nil, slowDriver{calls: calls})
	changed := make(chan struct{}, 1)
	m.OnProvidersChange = func() { changed <- struct{}{} }
	m.Providers(ctx)
	if err := m.SetEnabled(ctx, "slow", false); err != nil {
		t.Fatal(err)
	}

	// A new detection keeps what the last one found for a harness turned off.
	m.mu.Lock()
	wait := m.detectLocked()
	m.mu.Unlock()
	select {
	case <-wait:
	case <-time.After(3 * time.Second):
		t.Fatal("detection did not finish")
	}
	if calls.Load() != 1 {
		t.Fatalf("detections with the harness off = %d, want 1", calls.Load())
	}

	// Turning it on detects it again at once.
	if err := m.SetEnabled(ctx, "slow", true); err != nil {
		t.Fatal(err)
	}
	select {
	case <-changed:
	case <-time.After(time.Second):
		t.Fatal("no detection after turning the harness on")
	}
	if got := m.Providers(ctx); len(got) != 1 || got[0].Version != "2" {
		t.Fatalf("after turning on = %+v", got)
	}
}
