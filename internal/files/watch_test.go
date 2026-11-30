package files

import (
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

type fakeWatcher struct {
	mu     sync.Mutex
	dirs   []string
	closed bool
	events chan WatchEvent
	errors chan error
}

func newFakeWatcher() *fakeWatcher {
	return &fakeWatcher{
		events: make(chan WatchEvent, 32),
		errors: make(chan error, 4),
	}
}

func (f *fakeWatcher) Add(dir string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.dirs = append(f.dirs, dir)
	return nil
}
func (f *fakeWatcher) Remove(dir string) error   { return nil }
func (f *fakeWatcher) Events() <-chan WatchEvent { return f.events }
func (f *fakeWatcher) Errors() <-chan error      { return f.errors }
func (f *fakeWatcher) Close() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.closed {
		f.closed = true
		close(f.events)
	}
	return nil
}

func TestHubDebounceNewDirAndRelease(t *testing.T) {
	dir := t.TempDir()
	fw := newFakeWatcher()
	hub := NewHub(func() (Watcher, error) { return fw, nil }, nil)
	hub.debounce = 20 * time.Millisecond

	ch, unsub, err := hub.Subscribe(dir)
	if err != nil {
		t.Fatalf("Subscribe: %v", err)
	}

	// Rapid burst on same file -> debounced into one changed + one status.
	f := filepath.Join(dir, "a.go")
	fw.events <- WatchEvent{Path: f, Op: WatchWrite}
	fw.events <- WatchEvent{Path: f, Op: WatchWrite}

	gotChanged := false
	gotStatus := false
	deadline := time.After(500 * time.Millisecond)
	for !gotChanged || !gotStatus {
		select {
		case ev := <-ch:
			if ev.Type == "changed" && ev.Path == "a.go" {
				gotChanged = true
			}
			if ev.Type == "status" {
				gotStatus = true
			}
		case <-deadline:
			t.Fatalf("timed out waiting for events (changed=%v status=%v)", gotChanged, gotStatus)
		}
	}

	// Creating a new subdir adds it to the watcher.
	sub := filepath.Join(dir, "sub")
	if err := os.MkdirAll(sub, 0755); err != nil {
		t.Fatal(err)
	}
	fw.events <- WatchEvent{Path: sub, Op: WatchCreate}
	select {
	case <-ch:
	case <-time.After(500 * time.Millisecond):
		t.Fatal("timed out waiting for subdir create")
	}

	// Unsubscribing the last client closes the watcher.
	unsub()
	fw.mu.Lock()
	closed := fw.closed
	fw.mu.Unlock()
	if !closed {
		t.Fatalf("expected watcher to be closed when last subscriber leaves")
	}
}

func TestHubOverflow(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"d1", "d2", "d3"} {
		if err := os.MkdirAll(filepath.Join(dir, name), 0755); err != nil {
			t.Fatal(err)
		}
	}
	fw := newFakeWatcher()
	hub := NewHub(func() (Watcher, error) { return fw, nil }, nil)
	hub.maxDirs = 2

	ch, unsub, err := hub.Subscribe(dir)
	defer unsub()
	if err != nil {
		t.Fatalf("Subscribe: %v", err)
	}
	select {
	case ev := <-ch:
		if ev.Type != "overflow" {
			t.Fatalf("expected overflow event, got %+v", ev)
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatal("timed out waiting for overflow")
	}
}
