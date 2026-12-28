package notify

import (
	"context"
	"log"
	"slices"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/data"
)

// A count cannot distinguish an answered question from another still open
// in the same thread. Only the owner has the request tables.
func (n *Notifier) openQuestions(ctx context.Context, thread string) (map[string]bool, error) {
	rows, err := n.db.QueryContext(ctx, `SELECT id FROM thread_requests WHERE thread_id = ?
		UNION ALL SELECT id FROM thread_questions WHERE thread_id = ? AND state IN ('open','failed')`, thread, thread)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	open := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		open[eventID("thread.waiting", thread, id)] = true
	}
	return open, rows.Err()
}

func (n *Notifier) resolved(ctx context.Context, nt data.Notice) bool {
	if nt.Kind != "thread.waiting" {
		return false
	}
	thread := strings.TrimPrefix(nt.URL, "/threads/")
	t, err := n.store.Threads().Get(ctx, thread)
	if err != nil || t.NodeID != n.node {
		return false
	}
	open, err := n.openQuestions(ctx, thread)
	return err == nil && !open[nt.ID]
}

// Read the notices first, so a newly opened request cannot be retired on
// the strength of an older query. Propagate resolution through the inbox.
func (n *Notifier) retireQuestions(thread string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	rows, err := n.db.QueryContext(ctx, `SELECT id FROM notices WHERE kind = 'thread.waiting'
		AND url = ? AND read_at IS NULL AND archived_at IS NULL AND created_at >= ?`,
		"/threads/"+thread, time.Now().Add(-fresh).UTC().Format(time.RFC3339Nano))
	if err != nil {
		return
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) != nil {
			return
		}
		ids = append(ids, id)
	}
	if rows.Err() != nil || len(ids) == 0 || n.Mode(ctx, "thread.waiting") != ModeAuto {
		return
	}
	open, err := n.openQuestions(ctx, thread)
	if err != nil {
		return
	}
	ids = slices.DeleteFunc(ids, func(id string) bool { return open[id] })
	if len(ids) > 0 {
		if err := n.store.MarkNoticesRead(ctx, ids); err != nil {
			log.Printf("notify: retire questions: %v", err)
		}
	}
}
