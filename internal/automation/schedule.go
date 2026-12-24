package automation

import (
	"context"
	"slices"
	"strconv"
	"time"

	"github.com/migueel15/dory/internal/signals"
)

// missedWindow is how late an occurrence lost while off may still run; a
// one-time date runs however late.
const missedWindow = time.Hour

func location(sc Schedule) *time.Location {
	if sc.Timezone != "" {
		if loc, err := time.LoadLocation(sc.Timezone); err == nil {
			return loc
		}
	}
	return time.Local
}

// daily returns the occurrence of the day offset days from t, if it has one.
func daily(sc Schedule, t time.Time, offset int) (time.Time, bool) {
	hm, err := time.Parse("15:04", sc.Daily)
	if err != nil {
		return time.Time{}, false
	}
	loc := location(sc)
	y, m, d := t.In(loc).Date()
	at := time.Date(y, m, d+offset, hm.Hour(), hm.Minute(), 0, 0, loc)
	if len(sc.Weekdays) > 0 && !slices.Contains(sc.Weekdays, int(at.Weekday())) {
		return time.Time{}, false
	}
	return at, true
}

// latestDue is the last occurrence in (since, now]. start anchors intervals.
func latestDue(sc Schedule, start, since, now time.Time) (time.Time, bool) {
	var due time.Time
	switch {
	case sc.At != nil:
		due = *sc.At
	case sc.EveryMinutes > 0:
		every := time.Duration(sc.EveryMinutes) * time.Minute
		if n := now.Sub(start) / every; n > 0 {
			due = start.Add(n * every)
		}
	default:
		for offset := 0; offset >= -8; offset-- {
			if at, ok := daily(sc, now, offset); ok && !at.After(now) {
				due = at
				break
			}
		}
	}
	return due, !due.IsZero() && due.After(since) && !due.After(now)
}

// nextAt is the next occurrence after now, for the reader.
func nextAt(sc Schedule, start, last, now time.Time) *time.Time {
	switch {
	case sc.At != nil:
		if sc.At.After(start) && sc.At.After(last) {
			return sc.At
		}
	case sc.EveryMinutes > 0:
		every := time.Duration(sc.EveryMinutes) * time.Minute
		at := start.Add((max(now.Sub(start), 0)/every + 1) * every)
		return &at
	default:
		for offset := 0; offset <= 8; offset++ {
			if at, ok := daily(sc, now, offset); ok && at.After(now) {
				return &at
			}
		}
	}
	return nil
}

func (s *Service) lastDue(ctx context.Context, id string) time.Time {
	var raw string
	if s.db().QueryRowContext(ctx, `SELECT last_due FROM automation_schedules WHERE automation_id = ?`, id).Scan(&raw) != nil {
		return time.Time{}
	}
	t, _ := time.Parse(time.RFC3339Nano, raw)
	return t
}

// fireSchedule queues what a schedule owes, at most once.
func (s *Service) fireSchedule(ctx context.Context, a Automation) error {
	start := anchor(a)
	since := start
	if last := s.lastDue(ctx, a.ID); last.After(since) {
		since = last
	}
	now := s.now()
	due, ok := latestDue(*a.Trigger.Schedule, start, since, now)
	if !ok {
		return nil
	}
	if a.Trigger.Schedule.At != nil || now.Sub(due) < missedWindow {
		e := signals.Event{ID: "schedule:" + a.ID + ":" + strconv.FormatInt(due.Unix(), 10), Source: signals.SourceSchedule,
			Type: signals.ScheduleDue, Via: signals.ViaLocal, OccurredAt: due.UTC()}
		if err := s.store(ctx, a, e); err != nil {
			return err
		}
	}
	_, err := s.db().ExecContext(ctx, `INSERT INTO automation_schedules(automation_id, last_due) VALUES (?, ?)
		ON CONFLICT(automation_id) DO UPDATE SET last_due = excluded.last_due`, a.ID, stamp(due))
	return err
}
