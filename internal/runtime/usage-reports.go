package runtime

import (
	"context"
	"fmt"
	"net/url"
	"sync"
	"sync/atomic"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/harness"
)

// Serialize calls for one account without blocking GET /api/node or other accounts.
type usageSlot struct {
	sync.Mutex
	timer  *time.Timer
	report atomic.Pointer[harness.UsageReport]
}

func (m *Manager) usageSlot(id string) *usageSlot {
	v, _ := m.reports.LoadOrStore(id, &usageSlot{})
	return v.(*usageSlot)
}

func (m *Manager) UsageReports() map[string]harness.UsageReport {
	out := map[string]harness.UsageReport{}
	for _, p := range m.registry.All() {
		id := p.Info().ID
		if v, ok := m.reports.Load(id); ok && m.Enabled(id) {
			if r := v.(*usageSlot).report.Load(); r != nil {
				out[id] = *r
			}
		}
	}
	return out
}

func (m *Manager) RefreshUsage(ctx context.Context) { m.RefreshUsageFor(ctx, "") }

func (m *Manager) RefreshUsageFor(ctx context.Context, only string) {
	var wg sync.WaitGroup
	for _, p := range m.registry.All() {
		id := p.Info().ID
		if only != "" && id != only || !m.Enabled(id) || !p.Info().Capabilities.UsageReport || p.Reader == nil && p.Usage == nil {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			slot := m.usageSlot(id)
			prev := slot.report.Load()
			slot.Lock()
			defer slot.Unlock()
			if prev == slot.report.Load() && ctx.Err() == nil {
				m.readUsage(ctx, p, slot)
			}
		}()
	}
	wg.Wait()
}

func (m *Manager) readUsage(ctx context.Context, p harness.EntryPoint, slot *usageSlot) {
	id := p.Info().ID
	var r harness.UsageReport
	var err error
	if p.Reader != nil {
		r, err = p.Reader.ReadUsage(ctx, harness.UsageQuery{IncludeResetDetails: true})
	} else {
		r.Windows, err = p.Usage.Usage(ctx)
	}
	if err != nil {
		if old := slot.report.Load(); old != nil {
			r = *old
		}
		r.Stale = true
		r.CanRedeem = false
		slot.report.Store(&r)
		return
	}
	if len(r.Windows) > 0 {
		m.saveUsage(ctx, id, r.Windows)
	}
	r.CheckedAt = time.Now().UTC()
	r.Revision = newRunID()
	r.CanRedeem = p.Redeemer != nil && r.AccountRef != "" && r.Resets != nil && r.Resets.State == "available" && r.Resets.Value != nil && r.Resets.Value.Available > 0
	slot.report.Store(&r)
	m.clearOneShotQuota(id)
	if slot.timer != nil {
		slot.timer.Stop()
	}
	if m.UsageNotice == nil || r.Resets == nil || r.Resets.State != "available" || r.Resets.Value == nil {
		return
	}
	var next time.Time
	for _, item := range r.Resets.Value.Items {
		if item.Status != "available" || item.ID == "" || item.ExpiresAt == nil {
			continue
		}
		for _, before := range []time.Duration{72 * time.Hour, time.Hour, 0} {
			at := item.ExpiresAt.Add(-before)
			if at.After(r.CheckedAt) && (next.IsZero() || at.Before(next)) {
				next = at
			}
		}
		left := item.ExpiresAt.Sub(r.CheckedAt)
		if left <= 0 || left > 72*time.Hour {
			continue
		}
		stamp, label := "72h", "Caduca en 72 horas o menos"
		if left <= time.Hour {
			stamp, label = "1h", "Caduca en una hora o menos"
		}
		key := p.Info().Driver + "\x00" + r.AccountRef + "\x00" + item.ID
		body := fmt.Sprintf("%s · %s · %s (%s)", p.Info().Name, item.Title, label, item.ExpiresAt.UTC().Format("02/01 15:04 UTC"))
		m.UsageNotice(ctx, "usage.expiring", key, stamp, body, "/usage?tab=limits&provider="+url.QueryEscape(id))
	}
	// Recheck the account at the next boundary even between scheduled polls.
	if !next.IsZero() {
		slot.timer = time.AfterFunc(time.Until(next), func() {
			if slot.report.Load() != &r {
				return
			}
			ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
			defer cancel()
			m.RefreshUsageFor(ctx, id)
		})
	}
}

func (m *Manager) RedeemUsage(ctx context.Context, id, rev, reset, key string) (harness.ResetOutcome, error) {
	p, ok := m.registry.Get(id)
	if !ok || !m.Enabled(id) || p.Redeemer == nil {
		return "", ErrProvider
	}
	slot := m.usageSlot(id)
	slot.Lock()
	defer slot.Unlock()
	r := slot.report.Load()
	if r == nil || !r.CanRedeem || r.Revision != rev || key == "" || len(key) > 128 {
		return "", apperr.New(apperr.Invalid, "Actualiza las recargas antes de canjear.")
	}
	for _, item := range r.Resets.Value.Items {
		if item.ID != reset || reset == "" || item.Status != "available" || item.ExpiresAt != nil && !item.ExpiresAt.After(time.Now()) {
			continue
		}
		attempt, stop := context.WithTimeout(ctx, 45*time.Second)
		defer stop()
		result, err := p.Redeemer.RedeemReset(attempt, harness.ResetRequest{AccountRef: r.AccountRef, ResetID: reset, IdempotencyKey: key})
		refresh, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
		defer cancel()
		m.readUsage(refresh, p, slot)
		return result, err
	}
	return "", apperr.New(apperr.Invalid, "La recarga ya no está disponible.")
}
