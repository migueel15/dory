package runtime

import (
	"strings"
	"time"
)

// oneShotQuotaCooldown is the bounded pause after a transient 429 or usage
// limit error when no reliable reset timestamp is known. Tests may override it.
var oneShotQuotaCooldown = 60 * time.Second

type oneShotQuotaKey struct {
	provider   string
	accountRef string
	model      string
}

func (m *Manager) oneShotAccountRef(provider string) string {
	if v, ok := m.reports.Load(provider); ok {
		if r := v.(*usageSlot).report.Load(); r != nil {
			return r.AccountRef
		}
	}
	return ""
}

func (m *Manager) oneShotQuotaBlocked(provider, model string, now time.Time) bool {
	accountRef := ""
	if v, ok := m.reports.Load(provider); ok {
		if r := v.(*usageSlot).report.Load(); r != nil {
			accountRef = r.AccountRef
			if !r.Stale {
				for _, w := range r.Windows {
					if w.Utilization >= 1.0 && w.ResetsAt.After(now) && windowAppliesToModel(w.Kind, model) {
						return true
					}
				}
			}
		}
	}
	key := oneShotQuotaKey{provider: provider, accountRef: accountRef, model: strings.ToLower(strings.TrimSpace(model))}
	if v, ok := m.oneShotCooldowns.Load(key); ok {
		if until, ok := v.(time.Time); ok {
			if until.After(now) {
				return true
			}
			m.oneShotCooldowns.Delete(key)
		}
	}
	return false
}

func (m *Manager) recordOneShotQuotaHit(provider, model string, now time.Time) {
	accountRef := ""
	until := now.Add(oneShotQuotaCooldown)
	if v, ok := m.reports.Load(provider); ok {
		if r := v.(*usageSlot).report.Load(); r != nil {
			accountRef = r.AccountRef
			if !r.Stale {
				for _, w := range r.Windows {
					if w.Utilization >= 1.0 && w.ResetsAt.After(now) && windowAppliesToModel(w.Kind, model) {
						until = w.ResetsAt
						break
					}
				}
			}
		}
	}
	key := oneShotQuotaKey{provider: provider, accountRef: accountRef, model: strings.ToLower(strings.TrimSpace(model))}
	m.oneShotCooldowns.Store(key, until)
}

func (m *Manager) clearOneShotQuotaKey(provider, model string) {
	key := oneShotQuotaKey{
		provider:   provider,
		accountRef: m.oneShotAccountRef(provider),
		model:      strings.ToLower(strings.TrimSpace(model)),
	}
	m.oneShotCooldowns.Delete(key)
}

func (m *Manager) clearOneShotQuota(provider string) {
	m.oneShotCooldowns.Range(func(k, _ any) bool {
		if qk, ok := k.(oneShotQuotaKey); ok && qk.provider == provider {
			m.oneShotCooldowns.Delete(k)
		}
		return true
	})
}

// windowAppliesToModel reports whether a provider usage window applies to model.
// Generic windows (five_hour, seven_day, etc.) apply to all models of that
// provider; model-family windows only apply to matching models.
func windowAppliesToModel(kind, model string) bool {
	k := strings.ToLower(strings.TrimSpace(kind))
	m := strings.ToLower(strings.TrimSpace(model))
	if k == "" || m == "" {
		return true
	}
	hasGemini := strings.Contains(k, "gemini")
	hasClaude := strings.Contains(k, "claude")
	hasGPT := strings.Contains(k, "gpt")
	if !hasGemini && !hasClaude && !hasGPT {
		return true
	}
	if hasGemini && strings.Contains(m, "gemini") {
		return true
	}
	if hasClaude && strings.Contains(m, "claude") {
		return true
	}
	if hasGPT && (strings.Contains(m, "gpt") || strings.Contains(m, "o1") || strings.Contains(m, "o3") || strings.Contains(m, "o4")) {
		return true
	}
	return false
}
