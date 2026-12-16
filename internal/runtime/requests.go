package runtime

import (
	"context"
	"encoding/json"
	"log"
)

// request records a request of the agent; the thread waits for the user.
func (m *Manager) request(ctx context.Context, thread string, r Request) {
	if r.CreatedAt == "" {
		r.CreatedAt = now()
	}
	qs, _ := json.Marshal(r.Questions)
	if _, err := m.db.ExecContext(ctx, `INSERT INTO thread_requests(id, thread_id, kind, message_id, questions, created_at) VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO NOTHING`, r.ID, thread, r.Kind, r.MessageID, string(qs), r.CreatedAt); err != nil {
		log.Printf("runtime: save request: %v", err)
		return
	}
	m.setStatus(ctx, thread, "waiting", "")
	m.emitJSON(ctx, thread, EventRequestOpened, map[string]string{"id": r.ID, "kind": r.Kind})
}

// pending says whether a request of the harness or ask_user still waits.
func (m *Manager) pending(ctx context.Context, thread, id string) (bool, error) {
	var exists bool
	if err := m.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM thread_requests WHERE id = ? AND thread_id = ? AND kind <> 'secret')`, id, thread).Scan(&exists); err != nil {
		return false, err
	}
	return exists, nil
}

// Requests returns what the agent of a thread is waiting for, oldest first.
func (m *Manager) Requests(ctx context.Context, thread string) ([]Request, error) {
	rows, err := m.db.QueryContext(ctx, `SELECT id, kind, message_id, questions, created_at FROM thread_requests WHERE thread_id = ? ORDER BY created_at`, thread)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Request{}
	for rows.Next() {
		r := Request{ThreadID: thread}
		var qs string
		if err = rows.Scan(&r.ID, &r.Kind, &r.MessageID, &qs, &r.CreatedAt); err != nil {
			return nil, err
		}
		if r.Kind == "secret" {
			r.Secret = &SecretPrompt{}
			_ = json.Unmarshal([]byte(qs), r.Secret)
		} else {
			_ = json.Unmarshal([]byte(qs), &r.Questions)
		}
		if r.Questions == nil {
			r.Questions = []Question{}
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// Answer resolves a pending request, or answers an asynchronous question.
func (m *Manager) Answer(ctx context.Context, thread, id string, answers [][]string) error {
	if _, err := m.local(ctx, thread); err != nil {
		return err
	}
	kind := cmdAnswer
	if _, err := m.question(ctx, thread, id); err == nil {
		// A client that leaves does not lose the answer it sent.
		kind, ctx = cmdAnswerAsync, context.WithoutCancel(ctx)
	}
	return m.do(thread, &command{kind: kind, ctx: ctx, req: id, answers: answers}).err
}

// resolved forgets an answered request; the turn goes on.
func (m *Manager) resolved(ctx context.Context, thread, id string) error {
	return m.resolveRequest(ctx, thread, id, true)
}

// resolveRequest forgets a request. With an active turn it returns the thread
// to working only if no other request waits, atomically with the delete, so a
// request recorded meanwhile keeps the thread waiting. Without an active turn
// it only drops the row and announces it, leaving the status as it is.
func (m *Manager) resolveRequest(ctx context.Context, thread, id string, active bool) error {
	tx, err := m.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM thread_requests WHERE id = ?`, id); err != nil {
		return err
	}
	working := false
	if active {
		var left bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM thread_requests WHERE thread_id = ?)`, thread).Scan(&left); err != nil {
			return err
		}
		if !left {
			if err := m.store.SetThreadStateTx(ctx, tx, thread, "working", ""); err != nil {
				return err
			}
			working = true
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if working {
		m.stateChanged(ctx, thread, "working", "")
	}
	m.emitJSON(ctx, thread, EventRequestResolved, map[string]string{"id": id})
	return nil
}

// dropRequests forgets the requests whose process died with the node; their
// threads end in error.
func (m *Manager) dropRequests(ctx context.Context) error {
	rows, err := m.db.QueryContext(ctx, `SELECT DISTINCT thread_id FROM thread_requests`)
	if err != nil {
		return err
	}
	var threads []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			threads = append(threads, id)
		}
	}
	rows.Close()
	for _, id := range threads {
		if t, err := m.local(ctx, id); err != nil || t.Status != "waiting" {
			continue
		}
		m.setStatus(ctx, id, "error", "")
		m.save(ctx, Message{ID: newRunID(), ThreadID: id, Role: "system", Code: "node.restarted_waiting", CreatedAt: now()})
	}
	_, err = m.db.ExecContext(ctx, `DELETE FROM thread_requests`)
	return err
}
