package runtime

import (
	"context"
	"encoding/json"
	"log"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/workspace"
)

// turnOutcome is how a turn ended, for the actor.
type turnOutcome struct {
	status, failure string
	// interrupted says the turn's context was cancelled.
	interrupted bool
	// usageLimit says the turn failed because the provider's usage limit was hit.
	usageLimit bool
	// notSent says the harness did not deliver the prompt.
	notSent bool
	// hadOutput says the model produced visible output or tool calls before ending.
	hadOutput bool
}

// record stores what a turn emits until it ends: messages, usage, the diff of
// the turn and the branch. It touches no state of the actor; opened tells the
// actor about a request of the harness.
func (m *Manager) record(ctx context.Context, turn startedTurn, opened func(harness.Request)) turnOutcome {
	t, marker, change, usage, run, root, base := turn.thread, turn.marker, turn.change, turn.usage, turn.run, turn.root, turn.base
	events := turn.session.Events()
	bg := context.WithoutCancel(ctx)
	status, failure := "idle", ""
	var usageLimit, notSent, hadOutput bool
	settings := turnSettings{Provider: t.Provider, Configured: ReportedSettings{Model: t.Model, Effort: t.Effort}}
	messages := turnMessages{run: run, items: map[string]Message{}}
	checkpoints := make(map[string]textCheckpoint)
	flush := func() {
		for _, id := range slices.Sorted(maps.Keys(checkpoints)) {
			msg := messages.items[id]
			msg.ThreadID, msg.Streaming = t.ID, false
			m.save(bg, msg)
			delete(checkpoints, id)
		}
	}
	m.emit(bg, ThreadEvent{ThreadID: t.ID, RunID: run, Type: EventTurnStarted, Payload: json.RawMessage(`{}`)})
	// An answer that started this turn stays in flight until the provider
	// shows it took it.
	pending := turn.question
	settle := func(state, code string) {
		if pending == "" {
			return
		}
		m.do(t.ID, &command{kind: cmdSettle, ctx: bg, req: pending, run: run, text: state, code: code})
		pending = ""
	}
	for event := range events {
		switch e := event.(type) {
		case harness.InputAdmitted, harness.TextDelta, harness.TextDone, harness.ToolStarted, harness.ToolUpdated, harness.ToolDone,
			harness.PlanUpdated, harness.RequestOpened, harness.AsyncQuestion, harness.StepUsage, harness.StepsUsage:
			settle(questionDelivered, "")
		case harness.TurnEnded:
			switch {
			case e.Reason == harness.Completed:
				settle(questionDelivered, "")
			case e.NotSent:
				settle(questionFailed, "not_sent")
			default:
				settle(questionUncertain, "")
			}
		}
		if ask, ok := event.(harness.AsyncQuestion); ok {
			// The card takes the place of any text written for the item.
			m.doneWriting(t.ID, ask.ItemID)
			delete(checkpoints, ask.ItemID)
			delete(messages.items, ask.ItemID)
			if res := m.do(t.ID, &command{kind: cmdAskAsync, ctx: bg, ask: &asyncQuestion{Source: "native", SourceItemID: ask.SourceItemID,
				MessageID: ask.ItemID, ProviderTurnID: ask.ProviderTurnID, Questions: ask.Questions}}); res.err != nil {
				log.Printf("runtime: save question: %v", res.err)
			}
			continue
		}
		if msg, ok := messages.apply(event); ok {
			hadOutput = true
			msg.ThreadID = t.ID
			usage.message(msg)
			switch e := event.(type) {
			case harness.TextDelta:
				at := time.Now()
				last, exists := checkpoints[msg.ID]
				if !exists || last.due(at, len(msg.Text)) {
					typ := ""
					if !exists {
						typ = EventItemStarted
					}
					if m.persist(bg, &msg, typ, "") {
						checkpoints[msg.ID] = textCheckpoint{at: at, size: len(msg.Text)}
					}
				}
				if _, exists := checkpoints[msg.ID]; !exists {
					checkpoints[msg.ID] = textCheckpoint{at: at}
				}
				m.publish(Update{ThreadID: t.ID, Message: &msg})
				m.liveText(msg, e.Delta, e.Replace)
			default:
				m.doneWriting(t.ID, msg.ID)
				delete(checkpoints, msg.ID)
				m.save(bg, msg)
				if done, ok := e.(harness.ToolDone); ok && done.Status == "failed" && isDoryAsk(msg.Tool) {
					m.withdrawAsks(t.ID)
				}
			}
			continue
		}
		switch e := event.(type) {
		case harness.StepUsage:
			usage.step(e)
		case harness.StepsUsage:
			usage.batch(e.Steps)
		case harness.SessionBound:
			if _, err := m.db.ExecContext(bg, `UPDATE thread_runtime SET session_id = ?, session_provider = ? WHERE thread_id = ?`, e.ID, t.Provider, t.ID); err != nil {
				log.Printf("runtime: save session: %v", err)
			} else {
				m.emitJSON(bg, t.ID, EventSessionBound, map[string]string{"provider": t.Provider, "session_id": e.ID})
			}
		case harness.SettingsReported:
			previous := settings.Reported
			if e.Model != "" {
				settings.Reported.Model = e.Model
				if change.To.ReportedModel != e.Model {
					change.To.ReportedModel = e.Model
					m.saveTurnModel(bg, t.ID, change.To)
					if marker.ID != "" {
						m.saveModelChange(bg, marker, change)
					}
				}
			}
			if e.Effort != "" {
				settings.Reported.Effort = e.Effort
			}
			if settings.Reported != previous {
				raw, _ := json.Marshal(settings)
				if _, err := m.db.ExecContext(bg, `UPDATE thread_runtime SET reported_settings = ? WHERE thread_id = ?`, string(raw), t.ID); err != nil {
					log.Printf("runtime: save reported settings: %v", err)
				} else {
					m.emitJSON(bg, t.ID, EventSettings, settings)
				}
			}
		case harness.UsageReported:
			m.saveUsage(bg, t.Provider, e.Windows)
		case harness.RequestOpened:
			m.request(bg, t.ID, e.Request)
			opened(e.Request)
		case harness.PromptSuggestionUpdated:
			m.setPromptSuggestion(t.ID, run, e.Text)
		case harness.TurnEnded:
			flush()
			if e.NotSent {
				notSent = true
				m.resetThreadState(t.ID)
			}
			m.emitJSON(bg, t.ID, EventTurnEnded, map[string]any{"run_id": run, "reason": e.Reason})
			switch {
			case e.Reason == harness.Interrupted || (e.Reason != harness.Completed && ctx.Err() != nil):
				status, failure = "idle", ""
				m.save(bg, Message{ID: newRunID(), ThreadID: t.ID, Role: "interrupt", Code: "turn.interrupted", CreatedAt: now()})
			case e.Reason == harness.Failed || e.Reason == harness.NoResponse:
				status, failure = "error", turnError(e)
				usageLimit = isUsageLimitError(failure)
				m.save(bg, Message{ID: newRunID(), ThreadID: t.ID, Role: "system", Code: turnFailureCode(e), Text: turnFailureText(e), Status: "failed", CreatedAt: now()})
			}
		}
	}

	// The stream ended without saying: the acknowledgement was lost.
	settle(questionUncertain, "")
	flush()
	m.doneWriting(t.ID, "")
	if err := usage.save(bg, m.db, t.ID, run, t.Provider, time.Now()); err != nil {
		log.Printf("runtime: save usage: %v", err)
	}
	// The process is gone: nothing can answer its requests any more.
	if _, err := m.db.ExecContext(bg, `DELETE FROM thread_requests WHERE thread_id = ?`, t.ID); err != nil {
		log.Printf("runtime: drop requests: %v", err)
	}
	// Keep the diff after Stop when possible, but never let a stalled git
	// filter hold the queue indefinitely.
	diffCtx, cancelDiff := context.WithTimeout(bg, 15*time.Second)
	defer cancelDiff()
	stop := context.AfterFunc(ctx, func() {
		select {
		case <-diffCtx.Done():
		case <-time.After(5 * time.Second):
			cancelDiff()
		}
	})
	defer stop()
	if base != "" {
		if files := workspace.TreeChanges(diffCtx, root, base, workspace.Snapshot(diffCtx, root)); len(files) > 0 {
			m.save(bg, Message{ID: run + ":changes", ThreadID: t.ID, RunID: run, Role: "changes", Tool: &ToolCall{Kind: "changes", Name: "changes", Files: files}, CreatedAt: now()})
		}
	}
	m.syncBranch(diffCtx, t.ID)
	return turnOutcome{status: status, failure: failure, usageLimit: usageLimit, notSent: notSent, hadOutput: hadOutput}
}

// isDoryAsk is a call to Dory's own ask_user through its MCP server.
func isDoryAsk(tool *ToolCall) bool {
	if tool == nil {
		return false
	}
	if tool.Tool == "ask_user" {
		return true
	}
	return tool.Name == "ask_user" || strings.HasSuffix(tool.Name, "_ask_user") || strings.HasSuffix(tool.Name, ":ask_user") || strings.HasSuffix(tool.Name, "/ask_user")
}
