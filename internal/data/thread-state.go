package data

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/schema"
)

// PeerConnectedSQL is shared by thread reads and the mesh's peer list.
const PeerConnectedSQL = `peers.revoked_at IS NULL AND peers.disabled_at IS NULL
	AND peers.last_error NOT GLOB 'incompatible_protocol:*'
	AND julianday(peers.last_seen) > julianday('now', '-30 seconds')`

// ThreadState is the last turn state advertised by the node that owns a thread.
type ThreadState struct {
	ID               string  `json:"id"`
	Status           string  `json:"status"`
	Error            string  `json:"error"`
	LastActivityAt   *string `json:"last_activity_at"`
	PendingQuestions int     `json:"pending_questions,omitempty"`
}

// SetThreadState changes the runtime state of a thread owned by this node.
func (s *Store) SetThreadState(ctx context.Context, id, status, failure string) error {
	at := s.now().UTC().Format(time.RFC3339Nano)
	res, err := s.db.ExecContext(ctx, `INSERT INTO thread_state (thread_id, node_id, status, error, last_activity_at, updated_at)
		SELECT id, node_id, ?, ?, ?, ? FROM threads WHERE id = ? AND node_id = ?
		ON CONFLICT(thread_id) DO UPDATE SET node_id = excluded.node_id, status = excluded.status,
			error = excluded.error, last_activity_at = excluded.last_activity_at, updated_at = excluded.updated_at`,
		status, failure, at, at, id, s.log.Node())
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return ErrNotFound
	}
	return nil
}

// SetThreadPendingQuestions updates the count of open asynchronous questions for a thread owned by this node.
func (s *Store) SetThreadPendingQuestions(ctx context.Context, id string, count int) error {
	if count < 0 {
		count = 0
	}
	at := s.now().UTC().Format(time.RFC3339Nano)
	res, err := s.db.ExecContext(ctx, `INSERT INTO thread_state (thread_id, node_id, status, error, pending_questions, updated_at)
		SELECT id, node_id, 'idle', '', ?, ? FROM threads WHERE id = ? AND node_id = ?
		ON CONFLICT(thread_id) DO UPDATE SET node_id = excluded.node_id, pending_questions = excluded.pending_questions, updated_at = excluded.updated_at`,
		count, at, id, s.log.Node())
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return ErrNotFound
	}
	return nil
}

// ThreadErrors returns the error text advertised for each of the given
// threads that is in error, keyed by thread id. It reads replicated state, so
// it also covers threads owned by other nodes, but only when the state belongs
// to the thread's current owner.
func (s *Store) ThreadErrors(ctx context.Context, ids []string) (map[string]string, error) {
	out := map[string]string{}
	if len(ids) == 0 {
		return out, nil
	}
	arg, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := s.readDB().QueryContext(ctx, `SELECT s.thread_id, s.error FROM thread_state AS s
		JOIN threads AS t ON t.id = s.thread_id AND t.node_id = s.node_id
		WHERE s.status = 'error' AND s.error <> ''
		AND s.thread_id IN (SELECT value FROM json_each(?))`, string(arg))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, text string
		if err := rows.Scan(&id, &text); err != nil {
			return nil, err
		}
		if text = strings.TrimSpace(text); text != "" {
			out[id] = text
		}
	}
	return out, rows.Err()
}

func threadUnread(activity, read *string) bool {
	if activity == nil {
		return false
	}
	if read == nil {
		return true
	}
	at, activityErr := time.Parse(time.RFC3339Nano, *activity)
	seen, readErr := time.Parse(time.RFC3339Nano, *read)
	return activityErr == nil && readErr == nil && at.After(seen)
}

// MarkThreadRead records a read only if the thread has unread activity.
func (s *Store) MarkThreadRead(ctx context.Context, id string) (Thread, error) {
	r := s.Threads()
	var t Thread
	spec, _ := schema.Lookup("thread")
	err := s.log.Tx(ctx, func(tx *oplog.Tx) error {
		raw, err := r.row(ctx, tx, id, false)
		if err != nil {
			return err
		}
		t, err = decode[Thread](raw)
		if err != nil || !t.Unread {
			return err
		}
		t, err = r.update(ctx, tx, spec, id, raw, nil, Fields{"read_at": s.now().UTC().Format(time.RFC3339Nano)})
		return err
	})
	return writeResult(t, err)
}
