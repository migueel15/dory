package automation

import (
	"context"
	"encoding/json"
	"log"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/signals"
)

const (
	tickEvery = 10 * time.Second
	retryIn   = 30 * time.Second
	// hourlyCap stops loops: a rule that runs this much is paused.
	hourlyCap    = 30
	defaultWait  = 24 * time.Hour
	runRetention = 30 * 24 * time.Hour
)

// Start runs the rules of this node until ctx ends.
func (s *Service) Start(ctx context.Context) {
	go func() {
		var pruned time.Time
		for {
			// Wake on wall-clock boundaries, including :00, even after a kick.
			now := s.now()
			next := time.After(now.Truncate(tickEvery).Add(tickEvery).Sub(now))
			s.tick(ctx)
			if s.now().Sub(pruned) > 24*time.Hour {
				pruned = s.now()
				s.prune(ctx)
			}
			select {
			case <-ctx.Done():
				return
			case <-next:
			case <-s.wake:
			}
		}
	}()
}

// Tick does everything due now and waits for it.
func (s *Service) Tick(ctx context.Context) { s.tick(ctx).Wait() }

func (s *Service) prune(ctx context.Context) {
	before := stamp(s.now().Add(-runRetention))
	for _, q := range []string{
		`DELETE FROM automation_events WHERE run_id IN (SELECT id FROM automation_runs WHERE finished_at < ?)`,
		`DELETE FROM automation_runs WHERE finished_at < ?`,
	} {
		if _, err := s.db().ExecContext(ctx, q, before); err != nil {
			log.Printf("automation: prune: %v", err)
		}
	}
}

// reconcile applies what happened to threads and expiry dates, and returns the
// rules of this node.
func (s *Service) reconcile(ctx context.Context) (map[string]Automation, error) {
	rules, err := s.all(ctx)
	if err != nil {
		return nil, err
	}
	out := map[string]Automation{}
	for _, a := range rules {
		if a.NodeID != s.Node {
			var revoked bool
			if a.Status == StatusActive && s.db().QueryRowContext(ctx, "SELECT revoked_at IS NOT NULL FROM peers WHERE node_id=?", a.NodeID).Scan(&revoked) == nil && revoked {
				s.pause(ctx, a, "Se revocó la máquina evaluadora. Elige otra antes de reanudar.")
			}
			continue
		}
		if a.ThreadID != "" {
			t, gone, err := s.threadState(ctx, a.ThreadID)
			if gone {
				if err := s.retire(ctx, a); err != nil {
					return nil, err
				}
				continue
			}
			if err == nil && t.ArchivedAt != nil && a.Status != StatusFinished {
				a = s.finish(ctx, a, "El hilo se archivó")
			}
		}
		updated, err := s.reconcileDestinations(ctx, a)
		if err != nil {
			log.Printf("automation: reconcile %s: %v", a.ID, err)
			// Leave its open runs untouched until the next successful read.
			out[a.ID] = Automation{}
			continue
		}
		a = updated
		if a.ID == "" {
			continue
		}
		if a.Status == StatusActive {
			if reason := s.missingResource(ctx, a); reason != "" {
				s.pause(ctx, a, reason)
				a.Status = StatusPaused
			}
		}
		if a.Status == StatusActive && a.Limits.ExpiresAt != nil && !a.Limits.ExpiresAt.After(s.now()) {
			a = s.finish(ctx, a, "Caducada")
		}
		out[a.ID] = a
	}
	return out, nil
}

func (s *Service) finish(ctx context.Context, a Automation, reason string) Automation {
	out, err := s.patch(ctx, a.ID, data.Fields{"status": StatusFinished, "status_reason": reason})
	if err != nil {
		log.Printf("automation: finish %s: %v", a.ID, err)
		return a
	}
	s.cancelRuns(ctx, a.ID, "La regla finalizó: "+reason)
	s.Changes("automation")
	return out
}

func (s *Service) pause(ctx context.Context, a Automation, reason string) {
	if _, err := s.patch(ctx, a.ID, data.Fields{"status": StatusPaused, "status_reason": reason}); err != nil {
		log.Printf("automation: pause %s: %v", a.ID, err)
		return
	}
	s.cancelRuns(ctx, a.ID, reason)
	s.Changes("automation")
	if s.Notices != nil {
		url := ""
		if a.ThreadID != "" {
			url = "/threads/" + a.ThreadID
		}
		s.Notices.Emit(ctx, "automation.run", a.ID, "paused:"+stamp(s.now()), "«"+a.Name+"» se ha pausado: "+reason, url)
	}
}

// tick fires schedules and advances the due runs, one at a time per rule.
func (s *Service) tick(ctx context.Context) *sync.WaitGroup {
	wg := &sync.WaitGroup{}
	rules, err := s.reconcile(ctx)
	if err != nil {
		log.Printf("automation: %v", err)
		return wg
	}
	for _, a := range rules {
		if a.Status == StatusActive && a.Trigger.Schedule != nil {
			if err := s.fireSchedule(ctx, a); err != nil {
				log.Printf("automation: schedule %s: %v", a.ID, err)
			}
		}
	}
	// Every open run is read, so those of a paused or moved rule end at once.
	open, err := queryRuns(ctx, s.db(), `WHERE finished_at IS NULL ORDER BY created_at, rowid`)
	if err != nil {
		log.Printf("automation: runs: %v", err)
		return wg
	}
	due := map[string]bool{}
	rows, err := s.db().QueryContext(ctx, `SELECT id, due_at FROM automation_runs WHERE finished_at IS NULL`)
	if err != nil {
		log.Printf("automation: runs: %v", err)
		return wg
	}
	for rows.Next() {
		var id, at string
		if rows.Scan(&id, &at) == nil {
			t := parseTime(&at)
			due[id] = t == nil || !t.After(s.now())
		}
	}
	rows.Close()
	next := map[string]string{}
	reserved := map[string]bool{}
	for _, r := range open {
		a, ok := rules[r.AutomationID]
		switch {
		case !ok:
			s.close(ctx, r, RunCancelled, "La regla se eliminó o cambió de máquina")
		case a.ID == "":
			continue
		case !r.Test && a.Status != StatusActive:
			s.close(ctx, r, RunCancelled, "La regla ya no está activa")
		case r.ActionVersion != "" && r.ActionVersion != actionVersion(a.Actions):
			s.close(ctx, r, RunCancelled, "Las acciones cambiaron mientras la ejecución estaba pendiente")
		case due[r.ID] && next[r.AutomationID] == "" && !reserved[a.ID]:
			next[r.AutomationID] = r.ID
		case r.TargetAction >= 0 && r.TargetAction < len(a.Actions):
			// A later event must not create another reusable thread while
			// the result of the first creation is still unknown.
			if nt := a.Actions[r.TargetAction].NewThread; nt != nil && nt.ReuseThread {
				reserved[a.ID] = true
			}
		}
	}
	for automation, id := range next {
		s.mu.Lock()
		busy := s.inflight[automation]
		s.inflight[automation] = true
		s.mu.Unlock()
		if busy {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			again := s.advance(ctx, id)
			s.mu.Lock()
			delete(s.inflight, automation)
			s.mu.Unlock()
			if again {
				s.kick()
			}
		}()
	}
	return wg
}

// hourly counts the runs a rule started in the last hour.
func (s *Service) hourly(ctx context.Context, automation string) int {
	var n int
	if err := s.db().QueryRowContext(ctx, `SELECT count(*) FROM automation_runs WHERE automation_id = ? AND counted_at > ?`,
		automation, stamp(s.now().Add(-time.Hour))).Scan(&n); err != nil {
		log.Printf("automation: count runs of %s: %v", automation, err)
	}
	return n
}

func (s *Service) postpone(ctx context.Context, r run, status, reason string, due time.Time) {
	if _, err := s.db().ExecContext(ctx, `UPDATE automation_runs SET status = ?, reason = ?, due_at = ? WHERE id = ? AND finished_at IS NULL`,
		status, reason, stamp(due), r.ID); err != nil {
		log.Printf("automation: postpone %s: %v", r.ID, err)
	}
	if r.Status != status || r.Reason != reason {
		s.changed(r.AutomationID)
	}
}

// waitOrExpire keeps a run for later while its waiting limit allows.
func (s *Service) waitOrExpire(ctx context.Context, a Automation, r run, reason string) {
	wait := defaultWait
	if a.Limits.WaitHours > 0 {
		wait = time.Duration(a.Limits.WaitHours) * time.Hour
	}
	if s.now().Sub(r.CreatedAt) >= wait {
		s.close(ctx, r, RunExpired, reason)
		return
	}
	s.postpone(ctx, r, RunWaiting, reason, s.now().Add(retryIn))
}

// An empty reading can mean another phase is running. A different
// fingerprint supersedes the queued attempt even on the same SHA.
func (s *Service) current(ctx context.Context, a Automation, events []signals.Event) (out []signals.Event, unknown bool, err error) {
	for _, e := range events {
		if e.Type != signals.CIFinished || e.Test || s.Signals == nil {
			out = append(out, e)
			continue
		}
		in := interest(a)
		in.Repo, in.Number, in.Branch, in.Types = e.Repo, e.Number, e.Branch, []string{signals.CIFinished}
		if e.Number != 0 {
			in.Branch = ""
		}
		now, err := s.Signals.Current(ctx, in)
		if err != nil {
			return nil, false, err
		}
		if len(now) == 0 {
			unknown = true
		} else if slices.ContainsFunc(now, func(c signals.Event) bool { return c.ID == e.ID }) {
			out = append(out, e)
		}
	}
	return out, unknown, nil
}

// outcome is the result actions are chosen by: any failure wins.
func outcome(events []signals.Event) string {
	out := ""
	for _, e := range events {
		if e.Result == signals.Failure {
			return e.Result
		}
		if e.Result != "" {
			out = e.Result
		}
	}
	return out
}

// advance runs the pending actions of a run. It reports whether the rule may
// have more work ready.
func (s *Service) advance(ctx context.Context, id string) bool {
	r, err := s.run(ctx, id)
	if err != nil || r.FinishedAt != nil {
		return false
	}
	for {
		// Reread before every action: pausing or deleting stops what waits.
		a, err := s.get(ctx, r.AutomationID)
		if err == errNotFound {
			s.close(ctx, r, RunCancelled, "La regla se eliminó")
			return true
		}
		if err != nil {
			log.Printf("automation: read %s: %v", r.AutomationID, err)
			return false
		}
		if fresh, err := s.run(ctx, id); err != nil || fresh.FinishedAt != nil {
			return true
		}
		if a.NodeID != s.Node || (!r.Test && a.Status != StatusActive) {
			s.close(ctx, r, RunCancelled, "La regla ya no está activa")
			return true
		}
		if r.ActionVersion != "" && r.ActionVersion != actionVersion(a.Actions) {
			s.close(ctx, r, RunCancelled, "Las acciones cambiaron mientras la ejecución estaba pendiente")
			return true
		}
		if a.ThreadID != "" && !r.Test {
			t, gone, err := s.threadState(ctx, a.ThreadID)
			if err != nil {
				s.waitOrExpire(ctx, a, r, "Esperando la sincronización del hilo")
				return false
			}
			if gone || t.ArchivedAt != nil {
				s.close(ctx, r, RunCancelled, "El hilo de la suscripción ya no está activo")
				return true
			}
		}
		if !r.Test && a.Limits.ExpiresAt != nil && !a.Limits.ExpiresAt.After(s.now()) {
			s.close(ctx, r, RunExpired, "La regla caducó")
			s.finish(ctx, a, "Caducada")
			return false
		}
		if !r.Test && !r.Counted {
			if a.Limits.MaxRuns > 0 && a.Runs >= a.Limits.MaxRuns {
				s.close(ctx, r, RunCancelled, "La regla alcanzó su máximo de ejecuciones")
				s.finish(ctx, a, "Máximo de ejecuciones alcanzado")
				return false
			}
			if s.hourly(ctx, a.ID) >= hourlyCap {
				s.pause(ctx, a, "Demasiadas ejecuciones en una hora (posible bucle)")
				return false
			}
			if cool := time.Duration(a.Limits.CooldownSeconds) * time.Second; cool > 0 && a.LastRunAt != nil && a.LastRunAt.Add(cool).After(s.now()) {
				s.postpone(ctx, r, RunGrouping, "Esperando el intervalo mínimo entre ejecuciones", a.LastRunAt.Add(cool))
				return false
			}
		}
		if r.ActionIndex >= len(a.Actions) {
			s.complete(ctx, a, r)
			return true
		}
		// Checked just before acting: a newer commit makes the result obsolete.
		events, unknown, err := s.current(ctx, a, r.Events)
		switch {
		case err != nil:
			s.waitOrExpire(ctx, a, r, "No se pudo comprobar el commit vigente")
			return false
		case unknown:
			s.waitOrExpire(ctx, a, r, "Todavía no se puede confirmar que el resultado siga vigente")
			return false
		case len(events) == 0:
			s.close(ctx, r, RunCancelled, "El resultado ya no corresponde al commit vigente")
			return true
		}
		r.Events = events
		result := outcome(r.Events)
		index := r.ActionIndex
		for index < len(a.Actions) {
			act := a.Actions[index]
			if !act.Deleted && (len(act.Results) == 0 || slices.Contains(act.Results, result)) && (!r.Test || act.Kind == ActionNotify) {
				break
			}
			index++
		}
		r.ActionIndex = index
		if index >= len(a.Actions) {
			s.complete(ctx, a, r)
			return true
		}
		if _, err := s.db().ExecContext(ctx, `UPDATE automation_runs SET events = ?, action_index = ? WHERE id = ?`, string(mustJSON(events)), index, r.ID); err != nil {
			log.Printf("automation: save %s: %v", r.ID, err)
			return false
		}
		if err := s.act(ctx, a, &r, index); err != nil {
			if stop, ok := err.(*actionError); ok {
				switch {
				case stop.skip:
					r.ActionIndex = index + 1
					if _, err := s.db().ExecContext(ctx, "UPDATE automation_runs SET action_index=? WHERE id=?", r.ActionIndex, r.ID); err != nil {
						return false
					}
					continue
				case stop.pause:
					s.close(ctx, r, RunFailed, stop.reason)
					s.pause(ctx, a, stop.reason)
				case stop.finish != "":
					s.close(ctx, r, RunCancelled, stop.finish)
					s.finish(ctx, a, stop.finish)
				case stop.wait:
					s.waitOrExpire(ctx, a, r, stop.reason)
					return false
				default:
					s.close(ctx, r, RunFailed, stop.reason)
				}
				return true
			}
			log.Printf("automation: run %s: %v", r.ID, err)
			s.waitOrExpire(ctx, a, r, "Error al ejecutar la acción; se reintentará")
			return false
		}
		if !r.Test && !r.Counted {
			s.count(ctx, a, &r)
		}
		r.ActionIndex, r.Finish = index+1, r.Finish || a.Actions[index].Finish
		if _, err := s.db().ExecContext(ctx, `UPDATE automation_runs SET action_index = ?, finish = ? WHERE id = ?`, r.ActionIndex, r.Finish, r.ID); err != nil {
			log.Printf("automation: save %s: %v", r.ID, err)
			return false
		}
	}
}

// count marks the first action done by a run.
func (s *Service) count(ctx context.Context, a Automation, r *run) {
	now := stamp(s.now())
	r.Counted = true
	if _, err := s.db().ExecContext(ctx, `UPDATE automation_runs SET counted_at = ? WHERE id = ?`, now, r.ID); err != nil {
		log.Printf("automation: count %s: %v", r.ID, err)
	}
	if _, err := s.patch(ctx, a.ID, data.Fields{"runs": json.Number(strconv.Itoa(a.Runs + 1)), "last_run_at": now}); err != nil {
		log.Printf("automation: count %s: %v", a.ID, err)
	}
}

func (s *Service) complete(ctx context.Context, a Automation, r run) {
	reason := ""
	if !r.Counted && !r.Test {
		reason = "Ninguna acción para el resultado " + strconv.Quote(outcome(r.Events))
	}
	// A test of a rule without notify actions still shows that it arrives.
	if r.Test && !slices.ContainsFunc(a.Actions, func(x Action) bool { return x.Kind == ActionNotify }) {
		s.notify(ctx, a, r, 0, "Las acciones sobre hilos no se ejecutan en las pruebas")
		reason = ""
	}
	s.close(ctx, r, RunDone, reason)
	if r.Test {
		return
	}
	a, err := s.get(ctx, a.ID)
	if err != nil || a.Status != StatusActive {
		return
	}
	if a.Trigger.Watch && slices.ContainsFunc(r.Events, func(e signals.Event) bool {
		return e.Type == signals.PullMerged || e.Type == signals.PullClosed
	}) {
		reason := "La PR se cerró"
		if slices.ContainsFunc(r.Events, func(e signals.Event) bool { return e.Type == signals.PullMerged }) {
			reason = "La PR se fusionó"
		}
		s.finish(ctx, a, reason)
		return
	}
	switch {
	case r.Counted && (r.Finish || (a.Trigger.Schedule != nil && a.Trigger.Schedule.At != nil)):
		s.finish(ctx, a, "Completada")
	case a.Limits.MaxRuns > 0 && a.Runs >= a.Limits.MaxRuns:
		s.finish(ctx, a, "Máximo de ejecuciones alcanzado")
	}
}
