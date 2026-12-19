package files

import (
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"testing/synctest"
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
	synctest.Test(t, func(t *testing.T) {
		dir := t.TempDir()
		fw := newFakeWatcher()
		hub := NewHub(func() (Watcher, error) { return fw, nil }, nil)
		ch, unsub, err := hub.Subscribe(dir)
		if err != nil {
			t.Fatal(err)
		}
		defer unsub()
		checkBatch := func(want Event) {
			t.Helper()
			// Let the watcher consume the burst, then advance its debounce timer.
			synctest.Wait()
			time.Sleep(2 * hub.debounce)
			synctest.Wait()
			if len(ch) != 2 {
				t.Fatalf("expected one file event and one status, got %d events", len(ch))
			}
			first, second := <-ch, <-ch
			if first.Type != want.Type || first.Path != want.Path || second.Type != "status" {
				t.Fatalf("want %+v and status, got %+v and %+v", want, first, second)
			}
		}
		f := filepath.Join(dir, "a.go")
		fw.events <- WatchEvent{Path: f, Op: WatchWrite}
		fw.events <- WatchEvent{Path: f, Op: WatchWrite}
		checkBatch(Event{Type: "changed", Path: "a.go"})
		sub := filepath.Join(dir, "sub")
		if err := os.MkdirAll(sub, 0755); err != nil {
			t.Fatal(err)
		}
		fw.events <- WatchEvent{Path: sub, Op: WatchCreate}
		checkBatch(Event{Type: "created", Path: "sub"})
		unsub()
		fw.mu.Lock()
		defer fw.mu.Unlock()
		if !slices.Contains(fw.dirs, sub) {
			t.Fatalf("new directory missing from watches: %v", fw.dirs)
		}
		if !fw.closed {
			t.Fatal("expected watcher to be closed when last subscriber leaves")
		}
	})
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
	if err != nil {
		t.Fatalf("Subscribe: %v", err)
	}
	defer unsub()
	select {
	case ev := <-ch:
		if ev.Type != "overflow" {
			t.Fatalf("expected overflow event, got %+v", ev)
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatal("timed out waiting for overflow")
	}
}
