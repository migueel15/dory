package files

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
)

const (
	defaultMaxWatchedDirs = 5000
	defaultDebounce       = 150 * time.Millisecond
)

// WatchOp describes a raw filesystem event kind.
type WatchOp uint8

const (
	WatchWrite WatchOp = iota + 1
	WatchCreate
	WatchRemove
	WatchRename
)

// WatchEvent is a single event from a Watcher.
type WatchEvent struct {
	Path string
	Op   WatchOp
}

// Watcher reports changes under a folder; fsnotify in production, a fake in tests.
type Watcher interface {
	Add(dir string) error
	Remove(dir string) error
	Events() <-chan WatchEvent
	Errors() <-chan error
	Close() error
}

// fsWatcher adapts fsnotify.Watcher to Watcher.
type fsWatcher struct {
	w      *fsnotify.Watcher
	events chan WatchEvent
	done   chan struct{}
}

// NewFSWatcher creates a production fsnotify-backed Watcher.
func NewFSWatcher() (Watcher, error) {
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}
	fw := &fsWatcher{
		w:      w,
		events: make(chan WatchEvent, 128),
		done:   make(chan struct{}),
	}
	go fw.pump()
	return fw, nil
}

func (f *fsWatcher) pump() {
	defer close(f.events)
	for {
		select {
		case <-f.done:
			return
		case ev, ok := <-f.w.Events:
			if !ok {
				return
			}
			var op WatchOp
			switch {
			case ev.Has(fsnotify.Create):
				op = WatchCreate
			case ev.Has(fsnotify.Remove):
				op = WatchRemove
			case ev.Has(fsnotify.Rename):
				op = WatchRename
			case ev.Has(fsnotify.Write):
				op = WatchWrite
			default:
				continue
			}
			select {
			case f.events <- WatchEvent{Path: ev.Name, Op: op}:
			case <-f.done:
				return
			}
		}
	}
}

func (f *fsWatcher) Add(dir string) error       { return f.w.Add(dir) }
func (f *fsWatcher) Remove(dir string) error    { return f.w.Remove(dir) }
func (f *fsWatcher) Events() <-chan WatchEvent  { return f.events }
func (f *fsWatcher) Errors() <-chan error       { return f.w.Errors }
func (f *fsWatcher) Close() error {
	select {
	case <-f.done:
	default:
		close(f.done)
	}
	return f.w.Close()
}

// Hub manages one Watcher per workspace root, shared across subscribers.
type Hub struct {
	newWatcher func() (Watcher, error)
	git        Git
	maxDirs    int
	debounce   time.Duration

	mu      sync.Mutex
	rooms   map[string]*watchRoom
	closed  bool
}

// NewHub creates a Hub using newWatcher (e.g. NewFSWatcher).
func NewHub(newWatcher func() (Watcher, error), git Git) *Hub {
	return &Hub{
		newWatcher: newWatcher,
		git:        git,
		maxDirs:    defaultMaxWatchedDirs,
		debounce:   defaultDebounce,
		rooms:      make(map[string]*watchRoom),
	}
}

// Subscribe attaches to events for root and returns the event channel and an
// unsubscribe function. When the last subscriber leaves, the watcher is closed.
func (h *Hub) Subscribe(root string) (<-chan Event, func(), error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		ch := make(chan Event)
		close(ch)
		return ch, func() {}, nil
	}

	room, ok := h.rooms[root]
	if !ok {
		w, err := h.newWatcher()
		if err != nil {
			return nil, nil, err
		}
		room = newWatchRoom(root, w, h.git, h.maxDirs, h.debounce)
		h.rooms[root] = room
		go room.run()
	}

	ch := make(chan Event, 64)
	id := room.addSub(ch)
	if room.overflowed() {
		select {
		case ch <- Event{Type: "overflow"}:
		default:
		}
	}

	var once sync.Once
	unsub := func() {
		once.Do(func() {
			h.mu.Lock()
			defer h.mu.Unlock()
			if room.removeSub(id) == 0 {
				delete(h.rooms, root)
				room.stop()
			}
		})
	}
	return ch, unsub, nil
}

// Close stops all active watchers.
func (h *Hub) Close() error {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.closed = true
	for k, room := range h.rooms {
		room.stop()
		delete(h.rooms, k)
	}
	return nil
}

type watchRoom struct {
	root     string
	w        Watcher
	git      Git
	maxDirs  int
	debounce time.Duration

	mu       sync.Mutex
	nextID   int
	subs     map[int]chan Event
	watched  int
	overflow bool
	stopped  bool
	done     chan struct{}
}

func newWatchRoom(root string, w Watcher, git Git, maxDirs int, debounce time.Duration) *watchRoom {
	r := &watchRoom{
		root:     filepath.Clean(root),
		w:        w,
		git:      git,
		maxDirs:  maxDirs,
		debounce: debounce,
		subs:     make(map[int]chan Event),
		done:     make(chan struct{}),
	}
	r.walkAndWatch(r.root)
	return r
}

func (r *watchRoom) addSub(ch chan Event) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.nextID++
	r.subs[r.nextID] = ch
	return r.nextID
}

func (r *watchRoom) removeSub(id int) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	if ch, ok := r.subs[id]; ok {
		delete(r.subs, id)
		close(ch)
	}
	return len(r.subs)
}

func (r *watchRoom) overflowed() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.overflow
}

func (r *watchRoom) stop() {
	r.mu.Lock()
	if r.stopped {
		r.mu.Unlock()
		return
	}
	r.stopped = true
	close(r.done)
	r.mu.Unlock()
	_ = r.w.Close()
}

func (r *watchRoom) broadcast(ev Event) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, ch := range r.subs {
		select {
		case ch <- ev:
		default:
		}
	}
}

func (r *watchRoom) addDir(dir string) bool {
	r.mu.Lock()
	if r.overflow {
		r.mu.Unlock()
		return false
	}
	if r.watched >= r.maxDirs {
		r.overflow = true
		r.mu.Unlock()
		r.broadcast(Event{Type: "overflow"})
		return false
	}
	r.watched++
	r.mu.Unlock()
	if err := r.w.Add(dir); err != nil {
		return false
	}
	return true
}

func (r *watchRoom) walkAndWatch(start string) {
	var candidates []string
	_ = filepath.WalkDir(start, func(p string, d fs.DirEntry, err error) error {
		if err != nil || !d.IsDir() {
			return nil
		}
		if p != start {
			name := d.Name()
			if name == "node_modules" {
				return filepath.SkipDir
			}
			if name == ".git" {
				// Watch .git non-recursively to detect index/HEAD changes.
				r.addDir(p)
				return filepath.SkipDir
			}
		}
		candidates = append(candidates, p)
		return nil
	})

	// Filter out git-ignored directories in one batch.
	ignored := map[string]bool{}
	if r.git != nil && len(candidates) > 1 {
		rels := make([]string, 0, len(candidates))
		for _, abs := range candidates {
			if abs == r.root {
				continue
			}
			if rel, err := filepath.Rel(r.root, abs); err == nil {
				rels = append(rels, filepath.ToSlash(rel)+"/")
			}
		}
		if ig, err := r.git.Ignored(context.Background(), r.root, rels); err == nil {
			ignored = ig
		}
	}

	for _, abs := range candidates {
		if abs != r.root {
			if rel, err := filepath.Rel(r.root, abs); err == nil {
				slash := filepath.ToSlash(rel)
				if ignored[slash] || ignored[slash+"/"] {
					continue
				}
			}
		}
		if !r.addDir(abs) {
			break
		}
	}
}

func (r *watchRoom) run() {
	pending := map[string]Event{}
	needStatus := false
	timer := time.NewTimer(time.Hour)
	if !timer.Stop() {
		select {
		case <-timer.C:
		default:
		}
	}
	defer timer.Stop()
	armed := false

	arm := func() {
		if !armed {
			timer.Reset(r.debounce)
			armed = true
		}
	}

	for {
		select {
		case <-r.done:
			return
		case <-r.w.Errors():
			// Ignore transient watcher errors.
		case ev, ok := <-r.w.Events():
			if !ok {
				return
			}
			// Ignore our own atomic write temp files.
			if strings.HasPrefix(filepath.Base(ev.Path), ".dory-tmp-") {
				continue
			}
			rel, err := filepath.Rel(r.root, ev.Path)
			if err != nil || strings.HasPrefix(rel, "..") {
				continue
			}
			slash := filepath.ToSlash(rel)
			if isGitInternal(slash) {
				needStatus = true
				arm()
				continue
			}

			// Watch newly created directories on the fly.
			if ev.Op == WatchCreate {
				if info, err := os.Stat(ev.Path); err == nil && info.IsDir() {
					if filepath.Base(ev.Path) != "node_modules" && filepath.Base(ev.Path) != ".git" {
						r.walkAndWatch(ev.Path)
					}
				}
			}

			dir := filepath.ToSlash(filepath.Dir(slash))
			if dir == "." {
				dir = ""
			}
			evType := "changed"
			switch ev.Op {
			case WatchCreate:
				evType = "created"
			case WatchRemove, WatchRename:
				evType = "removed"
			}
			pending[slash] = Event{Type: evType, Path: slash, Dir: dir}
			needStatus = true
			arm()

		case <-timer.C:
			armed = false
			for _, ev := range pending {
				r.broadcast(ev)
			}
			clear(pending)
			if needStatus {
				needStatus = false
				r.broadcast(Event{Type: "status"})
			}
		}
	}
}
