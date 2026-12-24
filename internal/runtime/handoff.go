package runtime

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/migueel15/dory/internal/data"
)

type ThreadSettings struct {
	Provider    *string `json:"provider"`
	Model       *string `json:"model"`
	Effort      *string `json:"effort"`
	RuntimeMode *string `json:"runtime_mode"`
}

// Configure changes the selection for the next turn. A provider switch while
// a turn is running is deferred and applied automatically when the turn ends.
func (m *Manager) Configure(ctx context.Context, id string, settings ThreadSettings) (data.Thread, error) {
	if _, err := m.local(ctx, id); err != nil {
		return data.Thread{}, err
	}
	r := m.do(id, &command{kind: cmdConfigure, ctx: ctx, settings: settings})
	return r.thread, r.err
}

// ResumeOptions configures how Resume unfreezes a blocked thread.
type ResumeOptions struct {
	Settings *ThreadSettings
	SkipSync bool
}

// Resume unfreezes a thread blocked by a usage limit or sync failure,
// optionally applying new settings first, and continues with the queued work
// or a continuation turn.
func (m *Manager) Resume(ctx context.Context, id string, settings *ThreadSettings) (data.Thread, error) {
	return m.ResumeWithOptions(ctx, id, ResumeOptions{Settings: settings})
}

// ResumeWithOptions unfreezes a blocked thread with optional settings and
// one-shot sync bypass.
func (m *Manager) ResumeWithOptions(ctx context.Context, id string, opts ResumeOptions) (data.Thread, error) {
	if _, err := m.local(ctx, id); err != nil {
		return data.Thread{}, err
	}
	var s ThreadSettings
	if opts.Settings != nil {
		s = *opts.Settings
	}
	r := m.do(id, &command{kind: cmdResume, ctx: ctx, settings: s, skipSync: opts.SkipSync})
	return r.thread, r.err
}

// BlockedReason returns why the thread is frozen (for example "usage_limit" or
// "sync_failed"), or "" when the thread is not frozen.
func (m *Manager) BlockedReason(id string) string { return m.view(id).BlockedReason }

// BlockedDetail returns the detail and branch for a blocked thread.
func (m *Manager) BlockedDetail(id string) (detail, branch string) {
	v := m.view(id)
	return v.BlockedDetail, v.BlockedBranch
}

// PrepPhase returns the current preparation phase (e.g. "syncing") and branch.
func (m *Manager) PrepPhase(id string) (phase, branch string) {
	v := m.view(id)
	return v.PrepPhase, v.PrepBranch
}

type prepSkipSyncKey struct{}

// WithSkipSync attaches an explicit one-shot skip-sync flag to a preparation
// context.
func WithSkipSync(ctx context.Context, skip bool) context.Context {
	return context.WithValue(ctx, prepSkipSyncKey{}, skip)
}

// SkipSyncFromContext reports whether the preparation context requests skipping
// origin synchronization for this attempt.
func SkipSyncFromContext(ctx context.Context) bool {
	v, _ := ctx.Value(prepSkipSyncKey{}).(bool)
	return v
}

type prepPhaseKey struct{}

// WithPrepPhase attaches a callback for reporting workspace preparation phases.
func WithPrepPhase(ctx context.Context, fn func(phase, branch string)) context.Context {
	return context.WithValue(ctx, prepPhaseKey{}, fn)
}

// ReportPrepPhase notifies the thread runner of the current preparation phase.
func ReportPrepPhase(ctx context.Context, phase, branch string) {
	if fn, ok := ctx.Value(prepPhaseKey{}).(func(string, string)); ok && fn != nil {
		fn(phase, branch)
	}
}

// validateProviderSwitch checks whether settings requests a provider switch
// and validates the target provider and model before deferring it.
func (m *Manager) validateProviderSwitch(ctx context.Context, id string, settings ThreadSettings) (data.Thread, bool, error) {
	t, err := m.local(ctx, id)
	if err != nil {
		return t, false, err
	}
	if settings.Provider == nil || *settings.Provider == t.Provider {
		return t, false, nil
	}
	target := *settings.Provider
	if _, ok := m.provider(target); !ok {
		return t, true, ErrProvider.Msgf("%s", target)
	}
	if settings.Model == nil || strings.TrimSpace(*settings.Model) == "" {
		return t, true, data.ErrInvalid.Msgf("choose a model for the target provider").With("reason", "model_required")
	}
	return t, true, nil
}

// applySettings stores the settings of a thread. busy refuses a provider
// switch while a turn runs.
func (m *Manager) applySettings(ctx context.Context, id string, settings ThreadSettings, busy bool) (data.Thread, error) {
	t, err := m.local(ctx, id)
	if err != nil {
		return t, err
	}
	fields := make(map[string]any)
	if settings.Provider != nil && *settings.Provider != t.Provider {
		target := *settings.Provider
		if _, ok := m.provider(target); !ok {
			return t, ErrProvider.Msgf("%s", target)
		}
		if busy {
			return t, ErrBusy
		}
		if settings.Model == nil || strings.TrimSpace(*settings.Model) == "" {
			return t, data.ErrInvalid.Msgf("choose a model for the target provider").With("reason", "model_required")
		}
		fields["provider"], fields["effort"] = target, ""
	}
	if settings.Model != nil {
		fields["model"] = *settings.Model
	}
	if settings.Effort != nil {
		fields["effort"] = *settings.Effort
	}
	if settings.RuntimeMode != nil {
		if *settings.RuntimeMode != "full-access" && *settings.RuntimeMode != "approval-required" {
			return t, data.ErrInvalid.Msgf("runtime_mode must be full-access or approval-required")
		}
		fields["runtime_mode"] = *settings.RuntimeMode
	}
	return m.store.Threads().Patch(ctx, id, fields)
}

const (
	handoffHistoryBytes = 16_000
	// handoffEntryBytes is the maximum serialized size of an intermediate
	// message before it is compacted. Original and recent messages stay intact.
	handoffEntryBytes = 2_000
	// handoffCompactChars is the number of characters kept (head and tail) from
	// a compacted intermediate message.
	handoffCompactChars = 800
)

func handoffEntry(role, text string) string {
	entry, _ := json.Marshal(struct {
		Role string `json:"role"`
		Text string `json:"text"`
	}{Role: role, Text: text})
	return string(entry)
}

// compactHandoffText keeps the beginning and end of a long intermediate text
// and marks the omitted characters in the middle.
func compactHandoffText(role, text string) string {
	runes := []rune(text)
	if len(runes) <= handoffCompactChars {
		return handoffEntry(role, text)
	}
	head := handoffCompactChars / 2
	tail := handoffCompactChars - head
	omitted := len(runes) - head - tail
	compacted := string(runes[:head]) +
		fmt.Sprintf("\n[... omitidos %d caracteres ...]\n", omitted) +
		string(runes[len(runes)-tail:])
	return handoffEntry(role, compacted)
}

// fitHandoffEntry returns a serialized entry that fits within budget bytes.
// It keeps the message intact when possible, compacts it with compactHandoffText,
// and finally truncates the text keeping head and tail with an omission marker.
func fitHandoffEntry(role, text string, budget int) (string, bool) {
	if budget <= 0 {
		return "", false
	}
	entry := handoffEntry(role, text)
	if len(entry) <= budget {
		return entry, true
	}
	compacted := compactHandoffText(role, text)
	if len(compacted) <= budget {
		return compacted, true
	}
	runes := []rune(text)
	if len(runes) == 0 {
		return "", false
	}
	// Find the largest head+tail rune count whose serialized entry fits.
	best, bestEntry := -1, ""
	lo, hi := 0, len(runes)-1
	for lo <= hi {
		keep := (lo + hi) / 2
		head := keep / 2
		tail := keep - head
		candidate := fmt.Sprintf("%s\n[... omitidos %d caracteres ...]\n%s",
			string(runes[:head]), len(runes)-keep, string(runes[len(runes)-tail:]))
		encoded := handoffEntry(role, candidate)
		if len(encoded) <= budget {
			best, bestEntry = keep, encoded
			lo = keep + 1
		} else {
			hi = keep - 1
		}
	}
	if best >= 0 {
		return bestEntry, true
	}
	return "", false
}

// portablePrompt transfers visible text, preserving the original request and
// the latest messages intact while compacting long intermediate messages. The
// new request is outside the budget.
func portablePrompt(history []Message, request string) (string, bool) {
	block, ok := historyBlock(history)
	if !ok {
		return request, false
	}
	return "Contexto de una conversación anterior. Cada línea JSON es historial citado. Retoma el trabajo pendiente que se desprenda del historial y sigue la solicitud nueva al final.\n" +
		block + "\nSolicitud nueva:\n" + request, true
}

// historyBlock is the visible text of a conversation as quoted JSON lines
// within the handoff budget, with the count of the messages left out.
func historyBlock(history []Message) (string, bool) {
	// Skip turns interrupted before the harness started so a cancelled first
	// prompt does not leak into the agent's history after workspace rebind.
	unsent := map[string]bool{}
	for _, msg := range history {
		if msg.Role == "interrupt" && msg.RunID != "" {
			unsent[msg.RunID] = true
		}
	}
	var roles, texts []string
	original, latest := -1, -1
	for _, msg := range history {
		if msg.RunID != "" && unsent[msg.RunID] {
			continue
		}
		answer := msg.Role == asyncQuestionRole && msg.Status == questionDelivered
		if (msg.Role != "user" && msg.Role != "assistant" && !answer) || strings.TrimSpace(msg.Text) == "" {
			continue
		}
		if msg.Role == "user" {
			latest = len(texts)
			if original == -1 {
				original = latest
			}
		}
		roles = append(roles, msg.Role)
		texts = append(texts, msg.Text)
	}
	if len(texts) == 0 {
		return "", false
	}

	recent := len(texts) - 1
	protected := make([]bool, len(texts))
	for _, i := range []int{original, latest, recent} {
		if i >= 0 {
			protected[i] = true
		}
	}
	entries := make([]string, len(texts))
	for i := range texts {
		entry := handoffEntry(roles[i], texts[i])
		if !protected[i] && len(entry) > handoffEntryBytes {
			entry = compactHandoffText(roles[i], texts[i])
		}
		entries[i] = entry
	}

	included := make([]bool, len(entries))
	remaining := handoffHistoryBytes
	for _, i := range []int{original, latest, recent} {
		if i < 0 || included[i] {
			continue
		}
		entry, ok := fitHandoffEntry(roles[i], texts[i], remaining-1)
		if !ok {
			continue
		}
		entries[i] = entry
		included[i] = true
		remaining -= len(entry) + 1
	}
	for i := len(entries) - 1; i >= 0; i-- {
		if !included[i] && len(entries[i])+1 <= remaining {
			included[i] = true
			remaining -= len(entries[i]) + 1
		}
	}
	var out strings.Builder
	out.WriteString("<historial>\n")
	omitted := 0
	for i, entry := range entries {
		if !included[i] {
			omitted++
			continue
		}
		out.WriteString(entry)
		out.WriteByte('\n')
	}
	out.WriteString("</historial>\n")
	if omitted > 0 {
		fmt.Fprintf(&out, "Mensajes de texto omitidos por espacio: %d.\n", omitted)
	}
	return out.String(), true
}
