package runtime

import (
	"context"
	"database/sql"
	"encoding/json"
	"log"
	"maps"
	"slices"
)

// ThreadEvent is one entry of the record of a thread. Durable events carry a
// Seq, numbered per thread without gaps; deltas (the fragments of a text that
// is being written) have none and only travel live.
type ThreadEvent struct {
	ThreadID  string          `json:"thread_id"`
	Seq       int             `json:"seq,omitempty"`
	RunID     string          `json:"run_id,omitempty"`
	Type      string          `json:"type"`
	ItemID    string          `json:"item_id,omitempty"`
	Payload   json.RawMessage `json:"payload,omitempty"`
	CreatedAt string          `json:"created_at,omitempty"`
}

// Durable event types.
const (
	EventTurnStarted     = "turn.started"
	EventItemStarted     = "item.started"
	EventItemCompleted   = "item.completed"
	EventRequestOpened   = "request.opened"
	EventRequestResolved = "request.resolved"
	EventQueueChanged    = "queue.changed"
	EventStateChanged    = "state.changed"
	EventSettings        = "settings.reported"
	EventSessionBound    = "session.bound"
	EventTurnEnded       = "turn.ended"
	EventMarker          = "marker"
	// EventDelta and EventPromptSuggestion are live only.
	EventDelta            = "delta"
	EventPromptSuggestion = "prompt.suggestion"
)

// markerRoles are the messages that mark a point of the conversation.
var markerRoles = map[string]bool{"clear": true, "interrupt": true, "model-change": true, "changes": true}

// messageEventType says which event records a message: a marker, an item that
// is still going on, or a finished one.
func messageEventType(msg Message) string {
	switch {
	case markerRoles[msg.Role]:
		return EventMarker
	case msg.Status == "running" || msg.Status == "waiting":
		return EventItemStarted
	}
	return EventItemCompleted
}

type execer interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

// appendEvent adds an event to the record of a thread with the next number.
// The actor is the only writer of its thread; the primary key backs that up.
func appendEvent(ctx context.Context, q execer, e ThreadEvent) (ThreadEvent, error) {
	if e.CreatedAt == "" {
		e.CreatedAt = now()
	}
	if len(e.Payload) == 0 {
		e.Payload = json.RawMessage(`{}`)
	}
	err := q.QueryRowContext(ctx, `INSERT INTO thread_events(thread_id, seq, run_id, type, item_id, payload, created_at)
		VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM thread_events WHERE thread_id = ?), ?, ?, ?, ?, ?) RETURNING seq`,
		e.ThreadID, e.ThreadID, e.RunID, e.Type, e.ItemID, string(e.Payload), e.CreatedAt).Scan(&e.Seq)
	return e, err
}

// emit records an event and sends it to the live subscribers. Recording and
// sending go together under one lock, so the live order is the numbering.
func (m *Manager) emit(ctx context.Context, e ThreadEvent) (ThreadEvent, bool) {
	m.evMu.Lock()
	defer m.evMu.Unlock()
	e, err := appendEvent(ctx, m.db, e)
	if err != nil {
		log.Printf("runtime: record event %s of %s: %v", e.Type, e.ThreadID, err)
		return e, false
	}
	m.sendEvent(e)
	return e, true
}

// emitJSON is emit with a payload to encode.
func (m *Manager) emitJSON(ctx context.Context, thread, typ string, payload any) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	m.emit(ctx, ThreadEvent{ThreadID: thread, Type: typ, Payload: raw})
}

// eventSub is a live subscription. When it cannot keep up its channel is
// closed instead of dropping events; the client resumes from the record.
type eventSub struct {
	ch     chan ThreadEvent
	thread string
	slow   bool
}

func (m *Manager) sendEvent(e ThreadEvent) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for s := range m.evSubs {
		if s.thread != e.ThreadID {
			continue
		}
		select {
		case s.ch <- e:
		default:
			s.slow = true
			close(s.ch)
			delete(m.evSubs, s)
		}
	}
}

// SubscribeEvents receives the live events of a thread. The channel is closed
// when the subscriber falls behind or stops; slow tells which.
func (m *Manager) SubscribeEvents(thread string) (events <-chan ThreadEvent, slow func() bool, stop func()) {
	s := &eventSub{ch: make(chan ThreadEvent, 512), thread: thread}
	m.mu.Lock()
	m.evSubs[s] = struct{}{}
	m.mu.Unlock()
	return s.ch, func() bool {
			m.mu.Lock()
			defer m.mu.Unlock()
			return s.slow
		}, func() {
			m.mu.Lock()
			defer m.mu.Unlock()
			if _, ok := m.evSubs[s]; ok {
				delete(m.evSubs, s)
				close(s.ch)
			}
		}
}

// EventsAfter returns the recorded events of a thread after seq, oldest first.
func (m *Manager) EventsAfter(ctx context.Context, thread string, after, limit int) ([]ThreadEvent, error) {
	rows, err := m.readDB().QueryContext(ctx, `SELECT seq, run_id, type, item_id, payload, created_at FROM thread_events
		WHERE thread_id = ? AND seq > ? ORDER BY seq LIMIT ?`, thread, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ThreadEvent
	for rows.Next() {
		e := ThreadEvent{ThreadID: thread}
		var payload string
		if err := rows.Scan(&e.Seq, &e.RunID, &e.Type, &e.ItemID, &payload, &e.CreatedAt); err != nil {
			return nil, err
		}
		e.Payload = json.RawMessage(payload)
		out = append(out, e)
	}
	return out, rows.Err()
}

// EventSeq is the number of the last event of a thread; 0 when it has none.
func (m *Manager) EventSeq(ctx context.Context, thread string) int {
	var seq int
	m.readDB().QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0) FROM thread_events WHERE thread_id = ?`, thread).Scan(&seq)
	return seq
}

// EventGap reports whether any sequence number in (after, maxSeq] is missing
// from thread_events for thread, along with the current maxSeq. If after is
// already at or past the last recorded seq, it is not considered a gap.
func (m *Manager) EventGap(ctx context.Context, thread string, after int) (bool, int, error) {
	var count, maxSeq int
	err := m.readDB().QueryRowContext(ctx,
		`SELECT COUNT(*), COALESCE(MAX(seq),
			(SELECT MAX(seq) FROM thread_events WHERE thread_id = ?1), 0)
		FROM thread_events WHERE thread_id = ?1 AND seq > ?2`,
		thread, after).Scan(&count, &maxSeq)
	if err != nil {
		return false, 0, err
	}
	return count > 0 && count < maxSeq-after, maxSeq, nil
}

// TrimArchivedEvents removes historical thread_events for a locally owned,
// archived, idle thread, keeping at most the highest seq (so numbering keeps
// advancing) and the last turn.ended event (used by importCutoff).
func (m *Manager) TrimArchivedEvents(ctx context.Context, thread string) error {
	if m.Running(thread) {
		return nil
	}
	m.evMu.Lock()
	defer m.evMu.Unlock()
	if m.Running(thread) {
		return nil
	}
	tx, err := m.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var ok int
	err = tx.QueryRowContext(ctx,
		`SELECT 1 FROM threads WHERE id = ? AND node_id = ? AND archived_at IS NOT NULL`,
		thread, m.node).Scan(&ok)
	if err != nil {
		return nil
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM thread_events
		WHERE thread_id = ?
		  AND seq <> COALESCE((SELECT MAX(seq) FROM thread_events WHERE thread_id = ?), -1)
		  AND seq <> COALESCE((SELECT MAX(seq) FROM thread_events WHERE thread_id = ? AND type = ?), -1)`,
		thread, thread, thread, EventTurnEnded); err != nil {
		return err
	}
	return tx.Commit()
}

// TrimAllArchivedEvents trims thread_events for all locally owned archived
// threads that still have more than two events, one short transaction per thread.
func (m *Manager) TrimAllArchivedEvents(ctx context.Context) error {
	rows, err := m.readDB().QueryContext(ctx, `SELECT t.id FROM threads t
		WHERE t.node_id = ? AND t.archived_at IS NOT NULL
		  AND (SELECT COUNT(*) FROM thread_events e WHERE e.thread_id = t.id) > 2`, m.node)
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	for _, id := range ids {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := m.TrimArchivedEvents(ctx, id); err != nil {
			return err
		}
	}
	return nil
}

// deltaPayload is what a live fragment carries: enough to start the item on
// a client that has not seen it, the new text and end, the length of the
// whole text after it in UTF-16 units (as JavaScript counts), so a client
// tells a fragment it already has from one after a gap.
func deltaPayload(msg Message, delta string, replace bool) json.RawMessage {
	raw, _ := json.Marshal(map[string]any{"id": msg.ID, "role": msg.Role, "run_id": msg.RunID, "created_at": msg.CreatedAt, "text": delta, "replace": replace, "end": utf16Len(msg.Text)})
	return raw
}

func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		if r >= 0x10000 {
			n += 2
		} else {
			n++
		}
	}
	return n
}

// liveText remembers the text being written and sends its new fragment.
func (m *Manager) liveText(msg Message, delta string, replace bool) {
	m.evMu.Lock()
	defer m.evMu.Unlock()
	if m.writing == nil {
		m.writing = map[string]map[string]Message{}
	}
	if m.writing[msg.ThreadID] == nil {
		m.writing[msg.ThreadID] = map[string]Message{}
	}
	m.writing[msg.ThreadID][msg.ID] = msg
	m.sendEvent(ThreadEvent{ThreadID: msg.ThreadID, RunID: msg.RunID, Type: EventDelta, ItemID: msg.ID, Payload: deltaPayload(msg, delta, replace)})
}

// doneWriting forgets a finished text, or every text of the thread with id "".
func (m *Manager) doneWriting(thread, id string) {
	m.evMu.Lock()
	defer m.evMu.Unlock()
	if id == "" {
		delete(m.writing, thread)
	} else {
		delete(m.writing[thread], id)
	}
}

// Writing returns the texts of a thread being written, each as a fragment
// that replaces the whole text: what a client that connects has missed.
func (m *Manager) Writing(thread string) []ThreadEvent {
	m.evMu.Lock()
	defer m.evMu.Unlock()
	var out []ThreadEvent
	for _, id := range slices.Sorted(maps.Keys(m.writing[thread])) {
		msg := m.writing[thread][id]
		out = append(out, ThreadEvent{ThreadID: thread, RunID: msg.RunID, Type: EventDelta, ItemID: msg.ID, Payload: deltaPayload(msg, msg.Text, true)})
	}
	return out
}

// PromptSuggestion is the ephemeral predicted next user prompt for a thread.
type PromptSuggestion struct {
	RunID string `json:"run_id"`
	Text  string `json:"text"`
}

func (m *Manager) setPromptSuggestion(thread, run, text string) {
	m.evMu.Lock()
	defer m.evMu.Unlock()
	if m.suggestions == nil {
		m.suggestions = map[string]PromptSuggestion{}
	}
	if text == "" {
		delete(m.suggestions, thread)
	} else {
		m.suggestions[thread] = PromptSuggestion{RunID: run, Text: text}
	}
	raw, _ := json.Marshal(PromptSuggestion{RunID: run, Text: text})
	m.sendEvent(ThreadEvent{ThreadID: thread, RunID: run, Type: EventPromptSuggestion, Payload: raw})
}

func (m *Manager) clearPromptSuggestion(thread string) {
	m.evMu.Lock()
	_, had := m.suggestions[thread]
	delete(m.suggestions, thread)
	if had {
		raw, _ := json.Marshal(PromptSuggestion{})
		m.sendEvent(ThreadEvent{ThreadID: thread, Type: EventPromptSuggestion, Payload: raw})
	}
	m.evMu.Unlock()
}

// PromptSuggestion returns the current ephemeral prompt suggestion for a thread, if any.
func (m *Manager) PromptSuggestion(thread string) (ThreadEvent, bool) {
	m.evMu.Lock()
	defer m.evMu.Unlock()
	sug, ok := m.suggestions[thread]
	if !ok || sug.Text == "" {
		return ThreadEvent{}, false
	}
	raw, _ := json.Marshal(sug)
	return ThreadEvent{ThreadID: thread, RunID: sug.RunID, Type: EventPromptSuggestion, Payload: raw}, true
}

// Save stores a message and records its event; for tools outside the runtime.
func (m *Manager) Save(ctx context.Context, msg Message) { m.save(ctx, msg) }
