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

// daysInMonth returns the number of days in (year, month).
func daysInMonth(year int, month time.Month) int {
	return time.Date(year, month+1, 0, 0, 0, 0, 0, time.UTC).Day()
}

// monthly returns the occurrence for the month offset months from start/t.
func monthly(sc Schedule, start, t time.Time, offset int) (time.Time, bool) {
	hm, err := time.Parse("15:04", sc.Daily)
	if err != nil {
		return time.Time{}, false
	}
	loc := location(sc)
	y, m, _ := t.In(loc).Date()
	target := time.Date(y, m+time.Month(offset), 1, 0, 0, 0, 0, loc)
	if iv := sc.Interval; iv > 1 {
		sy, sm, _ := start.In(loc).Date()
		diff := (target.Year()-sy)*12 + int(target.Month()-sm)
		if diff < 0 || diff%iv != 0 {
			return time.Time{}, false
		}
	}
	day := min(sc.MonthDay, daysInMonth(target.Year(), target.Month()))
	return time.Date(target.Year(), target.Month(), day, hm.Hour(), hm.Minute(), 0, 0, loc), true
}

// Civil dates are exactly one day apart even when local clocks change.
func civilDate(t time.Time) time.Time {
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
}

// daily returns the occurrence of the day offset days from t, if it has one.
func daily(sc Schedule, start, t time.Time, offset int) (time.Time, bool) {
	hm, err := time.Parse("15:04", sc.Daily)
	if err != nil {
		return time.Time{}, false
	}
	loc := location(sc)
	y, m, d := t.In(loc).Date()
	at := time.Date(y, m, d+offset, hm.Hour(), hm.Minute(), 0, 0, loc)
	if len(sc.Weekdays) > 0 {
		if !slices.Contains(sc.Weekdays, int(at.Weekday())) {
			return time.Time{}, false
		}
		if iv := sc.Interval; iv > 1 {
			sDay := civilDate(start.In(loc))
			// Anchor to Monday of start's week.
			sMon := sDay.AddDate(0, 0, -((int(sDay.Weekday()) + 6) % 7))
			aDay := civilDate(at)
			aMon := aDay.AddDate(0, 0, -((int(aDay.Weekday()) + 6) % 7))
			weeks := int(aMon.Sub(sMon).Hours() / (24 * 7))
			if weeks < 0 || weeks%iv != 0 {
				return time.Time{}, false
			}
		}
	} else if iv := sc.Interval; iv > 1 {
		sDay := civilDate(start.In(loc))
		aDay := civilDate(at)
		days := int(aDay.Sub(sDay).Hours() / 24)
		if days < 0 || days%iv != 0 {
			return time.Time{}, false
		}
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
		start = start.Truncate(time.Minute)
		every := time.Duration(sc.EveryMinutes) * time.Minute
		if n := now.Sub(start) / every; n > 0 {
			due = start.Add(n * every)
		}
	case sc.MonthDay > 0:
		span := max(sc.Interval, 1) + 1
		for offset := 0; offset >= -span; offset-- {
			if at, ok := monthly(sc, start, now, offset); ok && !at.After(now) {
				due = at
				break
			}
		}
	default:
		span := 8 * max(sc.Interval, 1)
		for offset := 0; offset >= -span; offset-- {
			if at, ok := daily(sc, start, now, offset); ok && !at.After(now) {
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
		start = start.Truncate(time.Minute)
		every := time.Duration(sc.EveryMinutes) * time.Minute
		at := start.Add((max(now.Sub(start), 0)/every + 1) * every)
		return &at
	case sc.MonthDay > 0:
		span := max(sc.Interval, 1) + 2
		for offset := 0; offset <= span; offset++ {
			if at, ok := monthly(sc, start, now, offset); ok && at.After(now) {
				return &at
			}
		}
	default:
		span := 8 * max(sc.Interval, 1)
		for offset := 0; offset <= span; offset++ {
			if at, ok := daily(sc, start, now, offset); ok && at.After(now) {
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
