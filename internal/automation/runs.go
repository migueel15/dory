package automation

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/signals"
)

const runColumns = `id, automation_id, status, reason, events, test, action_index, target_action, thread_id, node_id, counted_at, finish, created_at, finished_at, action_version`

// run is a stored run with what resuming it after a restart needs.
type run struct {
	Run
	ActionIndex   int
	TargetAction  int
	ActionVersion string
	Counted       bool
	Finish        bool
}

type scanner interface{ Scan(...any) error }

func scanRun(row scanner) (run, error) {
	var r run
	var events, created string
	var counted, finished *string
	err := row.Scan(&r.ID, &r.AutomationID, &r.Status, &r.Reason, &events, &r.Test, &r.ActionIndex, &r.TargetAction,
		&r.ThreadID, &r.NodeID, &counted, &r.Finish, &created, &finished, &r.ActionVersion)
	if err != nil {
		return r, err
	}
	r.Counted = counted != nil
	if t := parseTime(&created); t != nil {
		r.CreatedAt = *t
	}
	r.FinishedAt = parseTime(finished)
	return r, json.Unmarshal([]byte(events), &r.Events)
}

type querier interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func queryRuns(ctx context.Context, q querier, where string, args ...any) ([]run, error) {
	rows, err := q.QueryContext(ctx, `SELECT `+runColumns+` FROM automation_runs `+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []run
	for rows.Next() {
		r, err := scanRun(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Service) run(ctx context.Context, id string) (run, error) {
	return scanRun(s.db().QueryRowContext(ctx, `SELECT `+runColumns+` FROM automation_runs WHERE id = ?`, id))
}

func newID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return uuid(b)
}

func uuid(b [16]byte) string {
	b[6], b[8] = b[6]&0x0f|0x40, b[8]&0x3f|0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

// derived is a stable UUID, so repeating an action after a restart reuses it.
func derived(parts ...string) string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%q", parts)))
	return uuid([16]byte(sum[:16]))
}

// Handle is the sink of the event sources: it stores the event for every rule
// of this node that waits for it. Repeating an event is harmless.
func (s *Service) Handle(ctx context.Context, e signals.Event) error {
	rules, err := s.all(ctx)
	if err != nil {
		return err
	}
	for _, a := range rules {
		if a.NodeID != s.Node || a.Status != StatusActive || !matches(a.Trigger, e) {
			continue
		}
		// A CI result still current counts even if it ended just before the
		// subscription; it is checked again before acting.
		old := !e.OccurredAt.IsZero() && e.OccurredAt.Before(anchor(a).Truncate(time.Second))
		if old && e.Type != signals.CIFinished && !e.Test {
			continue
		}
		matched := e
		if e.Type == signals.CIFinished {
			matched.Workflow = a.Trigger.Workflow
		}
		if err := s.store(ctx, a, matched); err != nil {
			return err
		}
	}
	s.kick()
	return nil
}

func sameSubject(a, b signals.Event) bool {
	if a.Type != signals.CIFinished || b.Type != signals.CIFinished || a.Repo != b.Repo {
		return false
	}
	if a.Number != 0 || b.Number != 0 {
		return a.Number == b.Number
	}
	return a.Branch == b.Branch
}

// store records the event and creates or extends a run in one transaction.
func (s *Service) store(ctx context.Context, a Automation, e signals.Event) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db().BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var seen bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM automation_events WHERE automation_id = ? AND event_key = ?)`, a.ID, e.ID).Scan(&seen); err != nil || seen {
		return err
	}
	now := s.now()
	pending, err := queryRuns(ctx, tx, `WHERE automation_id = ? AND finished_at IS NULL AND test = 0 AND action_index = 0 AND target_action < 0 AND action_version = ? ORDER BY created_at`, a.ID, actionVersion(a.Actions))
	if err != nil {
		return err
	}
	// A result of a newer commit replaces the ones still waiting.
	for i, r := range pending {
		if s.inflight[a.ID] {
			break
		}
		kept := slices.DeleteFunc(slices.Clone(r.Events), func(old signals.Event) bool {
			return !e.Test && sameSubject(old, e) && old.SHA != e.SHA && !old.OccurredAt.After(e.OccurredAt)
		})
		if len(kept) == len(r.Events) {
			continue
		}
		pending[i].Events = kept
		if _, err := tx.ExecContext(ctx, `UPDATE automation_runs SET events = ? WHERE id = ?`, string(mustJSON(kept)), r.ID); err != nil {
			return err
		}
	}
	target := ""
	if !e.Test && !s.inflight[a.ID] && (a.Limits.GroupSeconds > 0 || a.Limits.CooldownSeconds > 0) {
		for _, r := range pending {
			if r.Status == RunGrouping {
				target = r.ID
				events := append(r.Events, e)
				if _, err := tx.ExecContext(ctx, `UPDATE automation_runs SET events = ? WHERE id = ?`, string(mustJSON(events)), r.ID); err != nil {
					return err
				}
				break
			}
		}
	}
	if target == "" {
		target = newID()
		status, due := RunQueued, now
		if !e.Test && a.Limits.GroupSeconds > 0 {
			status, due = RunGrouping, now.Add(time.Duration(a.Limits.GroupSeconds)*time.Second)
		} else if !e.Test && a.Limits.CooldownSeconds > 0 {
			status = RunGrouping
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO automation_runs(id, automation_id, event_key, status, events, test, due_at, created_at, action_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			target, a.ID, e.ID, status, string(mustJSON([]signals.Event{e})), e.Test, stamp(due), stamp(now), actionVersion(a.Actions)); err != nil {
			return err
		}
	}
	// A run left without events is obsolete.
	if _, err := tx.ExecContext(ctx, `UPDATE automation_runs SET status = ?, reason = ?, finished_at = ? WHERE automation_id = ? AND finished_at IS NULL AND events = '[]'`,
		RunCancelled, "Sustituido por un resultado más reciente", stamp(now), a.ID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO automation_events(automation_id, event_key, run_id, created_at) VALUES (?, ?, ?, ?)`, a.ID, e.ID, target, stamp(now)); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.changed(a.ID)
	return nil
}

func (s *Service) changed(id string) {
	if s.Changed != nil {
		s.Changed(id)
	}
}

// close ends a run that was still open.
func (s *Service) close(ctx context.Context, r run, status, reason string) {
	res, err := s.db().ExecContext(ctx, `UPDATE automation_runs SET status = ?, reason = ?, finished_at = ? WHERE id = ? AND finished_at IS NULL`,
		status, reason, stamp(s.now()), r.ID)
	if err == nil {
		if n, _ := res.RowsAffected(); n > 0 {
			s.changed(r.AutomationID)
		}
	}
}

func (s *Service) cancelRuns(ctx context.Context, automation, reason string) {
	if _, err := s.db().ExecContext(ctx, `UPDATE automation_runs SET status = ?, reason = ?, finished_at = ? WHERE automation_id = ? AND finished_at IS NULL AND test = 0`,
		RunCancelled, reason, stamp(s.now()), automation); err == nil {
		s.changed(automation)
	}
}

// Runs lists the last runs of a rule, asking the node that evaluates it.
func (s *Service) Runs(ctx context.Context, actor Actor, id string) ([]Run, error) {
	a, err := s.Get(ctx, actor, id)
	if err != nil {
		return nil, err
	}
	if a.NodeID != s.Node {
		var out struct {
			Runs []Run `json:"runs"`
		}
		err := s.Peers.Call(ctx, a.NodeID, "GET", "/peer/v2/automations/"+a.ID+"/runs", nil, &out)
		return out.Runs, err
	}
	return s.LocalRuns(ctx, id)
}

// LocalRuns lists the runs this node holds.
func (s *Service) LocalRuns(ctx context.Context, id string) ([]Run, error) {
	rows, err := queryRuns(ctx, s.db(), `WHERE automation_id = ? ORDER BY created_at DESC LIMIT 100`, id)
	if err != nil {
		return nil, err
	}
	out := make([]Run, len(rows))
	for i, r := range rows {
		out[i] = r.Run
	}
	return out, nil
}

// CancelRun drops a run that has not finished.
func (s *Service) CancelRun(ctx context.Context, actor Actor, id, runID string) error {
	if err := actor.RequireFullAccess(); err != nil {
		return err
	}
	a, err := s.Get(ctx, actor, id)
	if err != nil {
		return err
	}
	if a.NodeID != s.Node {
		return s.Peers.Call(ctx, a.NodeID, "POST", "/api/automations/"+a.ID+"/runs/"+url.PathEscape(runID)+"/cancel", nil, nil)
	}
	r, err := s.run(ctx, runID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && r.AutomationID != id) {
		return apperr.New(apperr.NotFound, "Esa ejecución no existe")
	}
	if err != nil {
		return err
	}
	s.close(ctx, r, RunCancelled, "Cancelada a mano")
	return nil
}

// Test queues a made-up event that only notifies.
func (s *Service) Test(ctx context.Context, actor Actor, id string) error {
	if err := actor.RequireFullAccess(); err != nil {
		return err
	}
	a, err := s.Get(ctx, actor, id)
	if err != nil {
		return err
	}
	if a.NodeID != s.Node {
		return s.Peers.Call(ctx, a.NodeID, "POST", "/api/automations/"+a.ID+"/test", nil, nil)
	}
	t := a.Trigger
	e := signals.Event{ID: "test:" + newID(), Source: t.Source, Via: signals.ViaLocal, Test: true, Repo: t.Repo,
		Number: t.Number, Branch: t.Branch, Workflow: t.Workflow, SHA: t.SHA, WebhookID: t.WebhookID,
		Title: "Evento de prueba", OccurredAt: s.now()}
	if len(t.Types) > 0 {
		e.Type = t.Types[0]
	}
	switch {
	case len(t.Results) > 0:
		e.Result = t.Results[0]
	default:
		for _, act := range a.Actions {
			if act.Kind == ActionNotify && len(act.Results) > 0 {
				e.Result = act.Results[0]
				break
			}
		}
	}
	if err := s.store(ctx, a, e); err != nil {
		return err
	}
	s.kick()
	return nil
}
