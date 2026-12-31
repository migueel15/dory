package automation

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strconv"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/signals"
)

const archivedDestination = "Todos los hilos de destino están archivados"

// Absence alone is not evidence of deletion on a replica.
func (s *Service) threadState(ctx context.Context, id string) (data.Thread, bool, error) {
	t, err := s.Store.ThreadIncludingArchived(ctx, id)
	if !isNotFound(err) {
		return t, false, err
	}
	ids, err := s.Store.Purged(ctx, "thread", []string{id})
	if err != nil {
		return t, false, err
	}
	if len(ids) == 0 {
		return t, false, &actionError{reason: "Esperando la sincronización del hilo", wait: true}
	}
	return t, true, nil
}

func (s *Service) saveActions(ctx context.Context, a Automation) (Automation, error) {
	d, err := s.Store.Automations().PatchIf(ctx, a.ID, stamp(a.UpdatedAt), data.Fields{"actions": a.Actions})
	if err != nil {
		return Automation{}, err
	}
	return fromData(d)
}

// Do not remove a rule if the user concurrently changed its destination.
func (s *Service) retire(ctx context.Context, a Automation) error {
	_, err := s.Store.Automations().PatchIf(ctx, a.ID, stamp(a.UpdatedAt), data.Fields{"archived_at": stamp(s.now())})
	if err == nil {
		s.cancelRuns(ctx, a.ID, "El hilo se eliminó")
		s.Changes("automation")
	}
	return err
}

// Import only a thread whose creation can be attributed to this action.
// The old history retained just the last target of each run.
func (s *Service) legacyTarget(ctx context.Context, a Automation, index int) (string, error) {
	var run, id string
	err := s.db().QueryRowContext(ctx, `SELECT id, thread_id FROM automation_runs
		WHERE automation_id=? AND target_action=? AND test=0 AND status='done' AND thread_id!=''
		ORDER BY created_at DESC, rowid DESC LIMIT 1`, a.ID, index).Scan(&run, &id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	// A later reuse records the same ID under a different run.
	if id != derived("thread", run, strconv.Itoa(index)) {
		var original string
		err = s.db().QueryRowContext(ctx, `SELECT id FROM automation_runs WHERE automation_id=? AND target_action=? AND thread_id=? ORDER BY created_at, rowid LIMIT 1`, a.ID, index, id).Scan(&original)
		if err != nil || id != derived("thread", original, strconv.Itoa(index)) {
			return "", err
		}
	}
	return id, nil
}

func (s *Service) reconcileDestinations(ctx context.Context, a Automation) (Automation, error) {
	dirty, deleted, archived := false, 0, 0
	for i := range a.Actions {
		act := &a.Actions[i]
		nt := act.NewThread
		if act.ID == "" {
			act.ID, dirty = newID(), true
			if nt != nil && nt.ReuseThread {
				id, err := s.legacyTarget(ctx, a, i)
				if err != nil {
					return a, err
				}
				act.BoundThreadID = id
			}
		}
		if nt != nil && nt.ProjectID == "" && nt.Worktree != nil && *nt.Worktree {
			nt.Worktree, dirty = nil, true
		}
		if act.BoundThreadID != "" {
			if _, gone, err := s.threadState(ctx, act.BoundThreadID); err == nil && gone {
				act.BoundThreadID, dirty = "", true
			}
		}
		if act.Kind != ActionThread {
			continue
		}
		if act.Deleted {
			deleted++
			continue
		}
		t, gone, err := s.threadState(ctx, act.ThreadID)
		if err != nil {
			continue
		}
		if gone {
			act.Deleted, dirty = true, true
			deleted++
		} else if t.ArchivedAt != nil {
			archived++
		}
	}
	if deleted == len(a.Actions) && deleted > 0 {
		return Automation{}, s.retire(ctx, a)
	}
	if dirty {
		var err error
		a, err = s.saveActions(ctx, a)
		if err != nil {
			return a, err
		}
	}
	if a.ThreadID != "" {
		return a, nil
	}
	if archived > 0 && archived+deleted == len(a.Actions) {
		if a.Status == StatusActive {
			s.pause(ctx, a, archivedDestination)
			a.Status = StatusPaused
		}
	} else if a.Status == StatusPaused && a.StatusReason == archivedDestination {
		if reason := s.missingResource(ctx, a); reason != "" {
			s.pause(ctx, a, reason)
			return a, nil
		}
		for _, act := range a.Actions {
			if act.Kind == ActionThread {
				if _, err := s.Store.Thread(ctx, act.ThreadID); err != nil {
					continue
				}
			}
			if (a.Limits.ExpiresAt != nil && !a.Limits.ExpiresAt.After(s.now())) || (a.Limits.MaxRuns > 0 && a.Runs >= a.Limits.MaxRuns) {
				return s.finish(ctx, a, "Se alcanzó el límite durante la pausa"), nil
			}
			return s.Resume(ctx, Actor{}, a.ID)
		}
	}
	return a, nil
}

// Confirm an archive or a purge. A row still in transit should not pause a rule.
func (s *Service) removed(ctx context.Context, entity, id string) bool {
	var gone bool
	table := "projects"
	if entity == "relay_webhook" {
		table = "relay_webhooks"
	}
	err := s.db().QueryRowContext(ctx, "SELECT archived_at IS NOT NULL FROM "+table+" WHERE id=?", id).Scan(&gone)
	if errors.Is(err, sql.ErrNoRows) {
		ids, err := s.Store.Purged(ctx, entity, []string{id})
		return err == nil && len(ids) > 0
	}
	return err == nil && gone
}

func (s *Service) missingResource(ctx context.Context, a Automation) string {
	if a.Trigger.Source == signals.SourceWebhook && s.removed(ctx, "relay_webhook", a.Trigger.WebhookID) {
		return "El webhook se eliminó. Elige otro antes de reanudar."
	}
	for _, act := range a.Actions {
		if nt := act.NewThread; nt != nil && nt.ProjectID != "" && s.removed(ctx, "project", nt.ProjectID) {
			return "El proyecto ya no está disponible. Elige otro antes de reanudar."
		}
	}
	return ""
}

// Only user configuration affects compatibility with a queued run.
func actionVersion(actions []Action) string {
	config := slices.Clone(actions)
	for i := range config {
		// An event can arrive before the first reconciliation after upgrade.
		if config[i].ID == "" {
			return ""
		}
		config[i].BoundThreadID, config[i].Deleted = "", false
	}
	return derived("actions", string(mustJSON(config)))
}
