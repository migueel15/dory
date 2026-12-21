package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/runtime"
)

const maxEventFieldRunes = 200

// threadEvent is what /api/events tells of a runtime.Update: enough to label
// what the agent is doing, without texts, outputs or diffs.
type threadEvent struct {
	ThreadID string          `json:"thread_id"`
	Message  *threadEventMsg `json:"message,omitempty"`
	Status   string          `json:"status,omitempty"`
	Error    string          `json:"error,omitempty"`
}

type threadEventMsg struct {
	Role string           `json:"role"`
	Tool *threadEventTool `json:"tool,omitempty"`
}

type threadEventTool struct {
	Kind    string            `json:"kind"`
	Tool    string            `json:"tool,omitempty"`
	Path    string            `json:"path,omitempty"`
	Files   []threadEventFile `json:"files,omitempty"`
	Command string            `json:"command,omitempty"`
	Pattern string            `json:"pattern,omitempty"`
	Query   string            `json:"query,omitempty"`
}

type threadEventFile struct {
	Path string `json:"path"`
}

func clipRunes(s string, max int) string {
	n := 0
	for i := range s {
		if n == max {
			return s[:i]
		}
		n++
	}
	return s
}

func lightUpdate(u runtime.Update) threadEvent {
	ev := threadEvent{
		ThreadID: u.ThreadID,
		Status:   u.Status,
		Error:    u.Error,
	}
	if u.Message != nil {
		msg := &threadEventMsg{Role: u.Message.Role}
		if t := u.Message.Tool; t != nil {
			lt := &threadEventTool{
				Kind:    t.Kind,
				Tool:    t.Tool,
				Path:    t.Path,
				Command: clipRunes(t.Command, maxEventFieldRunes),
				Pattern: clipRunes(t.Pattern, maxEventFieldRunes),
				Query:   clipRunes(t.Query, maxEventFieldRunes),
			}
			if len(t.Files) > 0 {
				lt.Files = []threadEventFile{{Path: t.Files[0].Path}}
			}
			msg.Tool = lt
		}
		ev.Message = msg
	}
	return ev
}

// threadActivity remembers the last event a connection got of each thread, so
// the fragments of one text send a single event.
type threadActivity map[string][]byte

// next encodes an update, or returns false when it repeats the last one. A
// status always goes out and forgets the thread: a new turn starts over.
func (a threadActivity) next(u runtime.Update) ([]byte, bool) {
	raw, _ := json.Marshal(lightUpdate(u))
	if u.Status != "" {
		delete(a, u.ThreadID)
		return raw, true
	}
	if bytes.Equal(a[u.ThreadID], raw) {
		return nil, false
	}
	a[u.ThreadID] = raw
	return raw, true
}

// Change tells clients that an entity changed, so they refetch it.
type Change struct {
	Entity string `json:"entity"`
	ID     string `json:"id"`
	// Data carries what a notification needs beyond the entity, e.g. which
	// device an agent opened.
	Data any `json:"data,omitempty"`
}

// Events fans out data changes and thread updates to the open clients over
// server-sent events.
type Events struct {
	runtime *runtime.Manager
	mu      sync.Mutex
	subs    map[chan Change]struct{}
	// epoch changes with every start of the node: a client that sees another
	// one has missed whatever happened in between and refetches everything.
	epoch string
}

func NewEvents(rt *runtime.Manager) *Events {
	return &Events{runtime: rt, subs: map[chan Change]struct{}{}, epoch: strconv.FormatInt(time.Now().UnixNano(), 36)}
}

// Changed is called after every committed write, local or replicated.
func (e *Events) Changed(entity, id string) {
	e.broadcast(Change{Entity: entity, ID: id})
}

// Notify tells the open clients about something that is not a stored change.
func (e *Events) Notify(c Change) {
	e.broadcast(c)
}

func (e *Events) broadcast(c Change) {
	e.mu.Lock()
	defer e.mu.Unlock()
	for ch := range e.subs {
		select {
		case ch <- c:
		default:
			// Drop slow subscribers so they reconnect and refetch instead of missing updates.
			delete(e.subs, ch)
			close(ch)
		}
	}
}

// serve streams "change" events for data and "thread" events with the
// activity of the threads: hints to refetch, not the record of a thread (that
// is /api/threads/{id}/stream). It starts with a "hello" carrying the epoch.
func (e *Events) serve(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeErr(w, r, apperr.New(apperr.Internal, "streaming unsupported"))
		return
	}
	changes := make(chan Change, 256)
	e.mu.Lock()
	e.subs[changes] = struct{}{}
	e.mu.Unlock()
	defer func() {
		e.mu.Lock()
		if _, ok := e.subs[changes]; ok {
			delete(e.subs, changes)
			close(changes)
		}
		e.mu.Unlock()
	}()
	// scope=notices serves the phone's background service: only notice changes,
	// no thread activity and a slow ping, so the radio can sleep between them.
	notices := r.URL.Query().Get("scope") == "notices"
	var updates <-chan runtime.Update
	if !notices {
		u, stop := e.runtime.Subscribe("")
		defer stop()
		updates = u
	}
	every := 25 * time.Second
	if notices {
		every = 3 * time.Minute
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	fmt.Fprintf(w, ": ready\n\nevent: hello\ndata: {\"epoch\":%q}\n\n", e.epoch)
	flusher.Flush()
	ping := time.NewTicker(every)
	defer ping.Stop()
	sendRaw := func(kind string, raw []byte) {
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", kind, raw)
		flusher.Flush()
	}
	send := func(kind string, v any) {
		raw, _ := json.Marshal(v)
		sendRaw(kind, raw)
	}
	activity := threadActivity{}
	for {
		select {
		case <-r.Context().Done():
			return
		case c, ok := <-changes:
			if !ok {
				return
			}
			if notices && c.Entity != "notice" {
				continue
			}
			send("change", c)
		case u := <-updates:
			if raw, ok := activity.next(u); ok {
				sendRaw("thread", raw)
			}
		case <-ping.C:
			fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}
