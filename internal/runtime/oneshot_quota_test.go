package runtime

import (
	"testing"
	"time"

	"github.com/migueel15/dory/internal/harness"
)

func TestOneShotQuotaGuardLocalReportAndCooldown(t *testing.T) {
	m := &Manager{}
	now := time.Now().UTC()

	// Known exhausted window blocks immediately without calling the provider.
	slot := m.usageSlot("claude")
	slot.report.Store(&harness.UsageReport{
		AccountRef: "acct-1",
		Windows: []harness.Window{
			{Kind: "five_hour", Utilization: 1.0, ResetsAt: now.Add(10 * time.Minute)},
		},
	})
	if !m.oneShotQuotaBlocked("claude", "claude-sonnet", now) {
		t.Fatal("expected claude to be blocked by exhausted local usage window")
	}
	// Another provider stays unaffected.
	if m.oneShotQuotaBlocked("codex", "gpt-5", now) {
		t.Fatal("expected codex not to be blocked by claude quota")
	}

	// Model-family window only blocks matching models.
	agSlot := m.usageSlot("antigravity")
	agSlot.report.Store(&harness.UsageReport{
		AccountRef: "acct-ag",
		Windows: []harness.Window{
			{Kind: "gemini-models-5h", Utilization: 1.0, ResetsAt: now.Add(10 * time.Minute)},
		},
	})
	if !m.oneShotQuotaBlocked("antigravity", "gemini-3-pro", now) {
		t.Fatal("expected gemini model to be blocked")
	}
	if m.oneShotQuotaBlocked("antigravity", "claude-sonnet", now) {
		t.Fatal("expected claude model on antigravity not to be blocked by gemini window")
	}

	// Transient 429 cooldown blocks the same (provider, account, model) and clears on account change or favourable read.
	m.recordOneShotQuotaHit("codex", "gpt-5-mini", now)
	if !m.oneShotQuotaBlocked("codex", "gpt-5-mini", now.Add(time.Second)) {
		t.Fatal("expected codex gpt-5-mini to be in cooldown")
	}
	if m.oneShotQuotaBlocked("codex", "gpt-5", now.Add(time.Second)) {
		t.Fatal("expected different model on codex not to be blocked")
	}
	m.clearOneShotQuota("codex")
	if m.oneShotQuotaBlocked("codex", "gpt-5-mini", now.Add(time.Second)) {
		t.Fatal("expected clearOneShotQuota to reactivate codex")
	}
}
