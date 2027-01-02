package runtime

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
)

const (
	// CaptainReactorSender is the internal sender identity for captain reactor
	// nudges and crew-change wakeups. Messages from this sender never appear as
	// human messages in the clean chat view and never trigger another nudge.
	CaptainReactorSender = "captain-reactor"

	// CaptainMessageCode marks an assistant message explicitly published to the
	// user through the clean captain_message_user channel.
	CaptainMessageCode = "captain.message"

	// CaptainNudgeCode marks a system message injected by the captain reactor.
	CaptainNudgeCode = "captain.unanswered_nudge"

	captainMaxNotices      = 20
	captainStatusMaxRunes  = 80
	captainUnreadMaxRunes  = 4000
	captainDefaultWakeWait = time.Second
)

// CaptainNotice records a crew movement or direct user message directed at a
// crew thread that should be surfaced to its captain on the next turn.
type CaptainNotice struct {
	Kind     string `json:"kind"`
	ThreadID string `json:"thread_id"`
	Title    string `json:"title"`
	Text     string `json:"text,omitempty"`
	At       string `json:"at"`
}

// IsCaptain reports whether t has been promoted to a captain thread.
func IsCaptain(t data.Thread) bool {
	return t.CaptainPromotedAt != nil && strings.TrimSpace(*t.CaptainPromotedAt) != ""
}

// owningCaptain walks the ownership chain (CaptainID, then ParentID) with cycle
// protection (at most 8 hops) to find the captain that owns t.
func (m *Manager) owningCaptain(ctx context.Context, t data.Thread) (data.Thread, bool) {
	if m.store == nil {
		return data.Thread{}, false
	}
	seen := map[string]bool{}
	cur := t
	for range 8 {
		if cur.ID == "" || seen[cur.ID] {
			return data.Thread{}, false
		}
		seen[cur.ID] = true
		if IsCaptain(cur) {
			return cur, true
		}
		nextID := ""
		if cur.CaptainID != nil && strings.TrimSpace(*cur.CaptainID) != "" {
			nextID = *cur.CaptainID
		} else if cur.ParentID != nil && strings.TrimSpace(*cur.ParentID) != "" {
			nextID = *cur.ParentID
		}
		if nextID == "" {
			return data.Thread{}, false
		}
		next, err := m.store.Threads().Get(ctx, nextID)
		if err != nil {
			return data.Thread{}, false
		}
		cur = next
	}
	return data.Thread{}, false
}

func teamInstructionsSection(cap data.Thread) string {
	crewInst := strings.TrimSpace(cap.CaptainCrewInstructions)
	if crewInst == "" {
		return ""
	}
	title := strings.TrimSpace(cap.Title)
	if title == "" {
		title = cap.ID
	}
	return "\n\n## Team instructions (from captain «" + title + "»)\nThese instructions apply to every thread and subagent working under this captain. Follow them strictly:\n\n" + crewInst
}

// CanBeCaptain checks whether a thread is eligible to be promoted to captain.
func CanBeCaptain(t data.Thread) error {
	if t.ArchivedAt != nil {
		return data.ErrInvalid.Msgf("an archived thread cannot be a captain")
	}
	if t.ParentID != nil {
		return data.ErrInvalid.Msgf("a subagent thread cannot be a captain")
	}
	if t.SideOf != nil {
		return data.ErrInvalid.Msgf("a side chat cannot be a captain")
	}
	if t.CaptainID != nil {
		return data.ErrInvalid.Msgf("a thread managed by another captain cannot be a captain")
	}
	return nil
}

// CaptainMessageUser publishes a visible message to the user on the clean
// captain channel, optionally attaching asynchronous questions.
func (m *Manager) CaptainMessageUser(ctx context.Context, threadID, text string, questions []Question) (Message, string, error) {
	t, err := m.local(ctx, threadID)
	if err != nil {
		return Message{}, "", err
	}
	if !IsCaptain(t) {
		return Message{}, "", apperr.New(apperr.Invalid, "this thread is not a captain; reply normally instead of calling captain_message_user")
	}
	text = strings.TrimSpace(text)
	if text == "" && len(questions) == 0 {
		return Message{}, "", apperr.New(apperr.Invalid, "captain_message_user requires text or at least one question")
	}

	// Race check (like T3 Code): if the user sent a newer human message while
	// this turn is running, reject once so the captain reads it before replying.
	runID := m.CurrentRunID(threadID)
	if runID != "" {
		if unread, ok := m.findUnreadCaptainUserMessage(ctx, threadID, runID); ok {
			m.captainMu.Lock()
			if m.captainSeenUnread == nil {
				m.captainSeenUnread = map[string]string{}
			}
			alreadySeen := m.captainSeenUnread[threadID] == unread.ID
			if !alreadySeen {
				m.captainSeenUnread[threadID] = unread.ID
			}
			m.captainMu.Unlock()
			if !alreadySeen {
				snippet := truncateRunes(strings.TrimSpace(unread.Text), captainUnreadMaxRunes)
				return Message{}, "", apperr.New(apperr.Conflict, fmt.Sprintf("new unread message from user arrived while this turn was running; read it and account for it before replying: %s", snippet))
			}
		}
	}

	msg := Message{
		ID:        newRunID(),
		ThreadID:  threadID,
		RunID:     runID,
		Role:      "assistant",
		Code:      CaptainMessageCode,
		Text:      text,
		CreatedAt: now(),
	}
	m.save(ctx, msg)

	var reqID string
	if len(questions) > 0 {
		reqID, err = m.AskAsync(ctx, threadID, questions)
		if err != nil {
			return msg, "", err
		}
	}
	return msg, reqID, nil
}

func (m *Manager) findUnreadCaptainUserMessage(ctx context.Context, threadID, currentRunID string) (Message, bool) {
	msgs, err := m.Messages(ctx, threadID)
	if err != nil {
		return Message{}, false
	}
	anchorID := currentRunID + ":user"
	anchorIdx := -1
	for i, msg := range msgs {
		if msg.ID == anchorID {
			anchorIdx = i
			break
		}
	}
	if anchorIdx < 0 {
		return Message{}, false
	}
	for i := len(msgs) - 1; i > anchorIdx; i-- {
		msg := msgs[i]
		if msg.Role == "user" && msg.SenderThreadID == "" && msg.Code == "" {
			return msg, true
		}
	}
	return Message{}, false
}

// SetCaptainStatus normalizes and stores the short status line of a captain.
func (m *Manager) SetCaptainStatus(ctx context.Context, threadID, status string) (string, error) {
	t, err := m.local(ctx, threadID)
	if err != nil {
		return "", err
	}
	if !IsCaptain(t) {
		return "", apperr.New(apperr.Invalid, "this thread is not a captain")
	}
	normalized := truncateRunes(strings.Join(strings.Fields(status), " "), captainStatusMaxRunes)
	if _, err := m.store.Threads().Patch(ctx, threadID, data.Fields{"captain_status": normalized}); err != nil {
		return "", err
	}
	m.emitJSON(ctx, threadID, EventSettings, map[string]any{"captain_status": normalized})
	m.publish(Update{ThreadID: threadID})
	return normalized, nil
}

// QueueCaptainNotice appends a notice to thread_runtime.captain_pending_notices
// for the given captain, keeping at most the last 20 entries.
func (m *Manager) QueueCaptainNotice(ctx context.Context, captainID string, notice CaptainNotice) error {
	if strings.TrimSpace(captainID) == "" {
		return nil
	}
	if notice.At == "" {
		notice.At = now()
	}
	notices := m.peekCaptainNotices(ctx, captainID)
	notices = append(notices, notice)
	if len(notices) > captainMaxNotices {
		notices = notices[len(notices)-captainMaxNotices:]
	}
	raw, err := json.Marshal(notices)
	if err != nil {
		return err
	}
	_, err = m.db.ExecContext(ctx, `UPDATE thread_runtime SET captain_pending_notices = ? WHERE thread_id = ?`, string(raw), captainID)
	return err
}

func (m *Manager) peekCaptainNotices(ctx context.Context, captainID string) []CaptainNotice {
	var raw string
	err := m.db.QueryRowContext(ctx, `SELECT captain_pending_notices FROM thread_runtime WHERE thread_id = ?`, captainID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) || err != nil || strings.TrimSpace(raw) == "" {
		return nil
	}
	var notices []CaptainNotice
	if err := json.Unmarshal([]byte(raw), &notices); err != nil {
		return nil
	}
	return notices
}

func (m *Manager) clearCaptainNotices(ctx context.Context, captainID string, count int) {
	if count <= 0 || strings.TrimSpace(captainID) == "" {
		return
	}
	notices := m.peekCaptainNotices(ctx, captainID)
	if len(notices) == 0 {
		return
	}
	if count >= len(notices) {
		notices = nil
	} else {
		notices = notices[count:]
	}
	raw := ""
	if len(notices) > 0 {
		if b, err := json.Marshal(notices); err == nil {
			raw = string(b)
		}
	}
	_, _ = m.db.ExecContext(ctx, `UPDATE thread_runtime SET captain_pending_notices = ? WHERE thread_id = ?`, raw, captainID)
}

// ScheduleCaptainWake debounces an internal wake turn for a captain when crew
// threads are assigned or returned.
func (m *Manager) ScheduleCaptainWake(captainID string) {
	if strings.TrimSpace(captainID) == "" {
		return
	}
	m.captainMu.Lock()
	defer m.captainMu.Unlock()
	delay := m.captainWakeDelay
	if delay <= 0 {
		delay = captainDefaultWakeWait
	}
	if m.captainWakeTimers == nil {
		m.captainWakeTimers = map[string]*time.Timer{}
	}
	if old := m.captainWakeTimers[captainID]; old != nil {
		old.Stop()
	}
	m.captainWakeTimers[captainID] = time.AfterFunc(delay, func() {
		m.captainMu.Lock()
		delete(m.captainWakeTimers, captainID)
		m.captainMu.Unlock()
		m.runCaptainWake(captainID)
	})
}

func (m *Manager) runCaptainWake(captainID string) {
	ctx := context.Background()
	t, err := m.local(ctx, captainID)
	if err != nil || t.ArchivedAt != nil || !IsCaptain(t) || m.Running(captainID) {
		return
	}
	notices := m.peekCaptainNotices(ctx, captainID)
	hasCrewChange := false
	for _, n := range notices {
		if n.Kind == "assigned" || n.Kind == "returned" {
			hasCrewChange = true
			break
		}
	}
	if !hasCrewChange {
		return
	}
	if err := m.SendFrom(ctx, captainID, CaptainReactorSender, "Actualización de tripulación: tienes avisos pendientes de hilos asignados o devueltos. Revísalos y actualiza al usuario con captain_message_user si corresponde."); err != nil {
		log.Printf("runtime: captain wake %s: %v", captainID, err)
	}
}

// RecordSystemMessage stores a system message on a local thread.
func (m *Manager) RecordSystemMessage(ctx context.Context, threadID, code, text string, params map[string]any) {
	if _, err := m.local(ctx, threadID); err != nil {
		return
	}
	m.save(ctx, Message{
		ID:        newRunID(),
		ThreadID:  threadID,
		Role:      "system",
		Code:      code,
		Text:      text,
		Params:    params,
		CreatedAt: now(),
	})
}

// ResetCaptainSession resets the cached thread state, closes the active harness
// process, and clears session_id/session_provider so the next turn starts fresh
// with the updated MCP catalog and instructions while keeping portable history.
func (m *Manager) ResetCaptainSession(ctx context.Context, threadID string) error {
	t, err := m.local(ctx, threadID)
	if err != nil {
		return err
	}
	m.resetThreadState(threadID)
	if m.pool != nil {
		m.pool.CloseProcess(threadID, t.Provider)
	}
	_, err = m.db.ExecContext(ctx, `UPDATE thread_runtime SET session_id = '', session_provider = '' WHERE thread_id = ?`, threadID)
	return err
}

func (m *Manager) maybeNudgeUnansweredCaptain(ctx context.Context, t data.Thread, current *Queued, out turnOutcome) {
	if !IsCaptain(t) || out.interrupted || out.status == "error" {
		return
	}
	if current == nil || current.Sender != "" || current.Question != "" {
		return
	}
	if strings.HasPrefix(strings.TrimSpace(current.Text), "/") {
		return
	}
	if m.turnHasCaptainMessage(ctx, t.ID, current.RunID) {
		return
	}
	note := "Terminaste el turno sin enviar una respuesta al usuario mediante captain_message_user. Envía ahora una respuesta concisa y clara usando captain_message_user."
	if err := m.SendFrom(ctx, t.ID, CaptainReactorSender, note); err != nil {
		log.Printf("runtime: captain nudge %s: %v", t.ID, err)
	}
}

func (m *Manager) turnHasCaptainMessage(ctx context.Context, threadID, runID string) bool {
	msgs, err := m.Messages(ctx, threadID)
	if err != nil {
		return false
	}
	anchorID := runID + ":user"
	afterAnchor := false
	for _, msg := range msgs {
		if msg.ID == anchorID {
			afterAnchor = true
			continue
		}
		if msg.Code == CaptainMessageCode && (msg.RunID == runID || afterAnchor) {
			return true
		}
	}
	return false
}

const captainPromptNote = "Nota de Capitán: tus mensajes normales NO los ve el usuario. Responde siempre al usuario mediante la herramienta captain_message_user."

func (m *Manager) captainInstructions(provider, model string, tools []string, deferredTools, dorySearch bool, thread data.Thread) string {
	have := make(map[string]bool, len(tools))
	for _, name := range tools {
		have[name] = true
	}
	head := "# Dory Captain\n\nYou are a Captain thread in Dory"
	if provider != "" {
		head += " running through " + provider
	}
	if model != "" {
		head += ", as " + strings.Join(strings.Fields(model), " ")
	}
	head += ". You orchestrate crew threads and communicate with the user exclusively through `captain_message_user`."
	isClaude := provider == "claude" || strings.HasPrefix(provider, "claude:")
	if deferredTools {
		if isClaude {
			head += " Essential Dory tools are available directly; other Dory and connector tools are deferred and loaded on demand with ToolSearch (select:mcp__dory__<name>)."
		} else {
			head += " Essential Dory tools are available directly; other Dory and connector tools are discovered on demand with your session's native tool discovery."
		}
	} else if dorySearch {
		head += " Dory loads only its core tools. Find any other Dory tool with `tool_search` (words or `select:name1,name2`) and run it with `tool_call` {name, arguments}."
	}

	rules := `## Captain rules
- Communicate with the user exclusively via ` + "`captain_message_user`" + `. Regular assistant output is internal and invisible to the user.
- You have NO web search, shell, or file tools. Never perform coding, file reading/editing, shell commands, or web research directly. Even for simple web research or up-to-date lookups, ALWAYS delegate to a crew thread with ` + "`subagent_spawn`" + ` (use ` + "`mode: \"chat\"`" + ` for web research or ` + "`mode: \"code\"`" + ` for repository work) or continue an existing thread with ` + "`thread_send`" + `, and send a brief acknowledgment first with ` + "`captain_message_user`" + `.
- Manage crew membership with ` + "`captain_thread`" + ` (assign, return, or inspect threads).
- Answer pending crew questions that you already know how to resolve with ` + "`captain_answer_request`" + `; leave product or user-owned decisions to the user.
- Do not poll or loop waiting for crew threads; their results arrive automatically.
- Limit review-fix loops to at most 2 rounds before escalating to the user.
- Ask the user for confirmation before merging, deploying, or taking irreversible actions.
- Keep ` + "`captain_status_update`" + ` concise (35 characters or fewer) reflecting what the crew is doing right now.
- When the user gives durable rules about how to coordinate (preferred models/efforts, review criteria) or rules for the whole team (forbidden files, conventions), save them with ` + "`captain_instructions_update`" + ` so they survive compactions and future sessions. You can read another captain's instructions with ` + "`captain_instructions_read`" + `.`

	parts := []string{head, rules}
	deferredGroups := deferredTools || dorySearch
	var compact []string
	for _, section := range instructionSections {
		ok := true
		for _, name := range section.needs {
			ok = ok && have[name]
		}
		if !ok {
			continue
		}
		if deferredGroups && section.summary != "" {
			compact = append(compact, section.summary)
			continue
		}
		parts = append(parts, section.text)
	}
	if len(compact) > 0 {
		hint := "Loaded on demand: find and load a tool with `tool_search` and run it with `tool_call`."
		if deferredTools {
			if isClaude {
				hint = "Loaded on demand: load each tool with ToolSearch (select:mcp__dory__<name>)."
			} else {
				hint = "Loaded on demand: discover and load these tools with your session's native tool discovery."
			}
		}
		parts = append(parts, "## Deferred tool groups\n"+hint+"\n"+strings.Join(compact, "\n"))
	}
	if custom := m.readCaptainCustomInstructions(); custom != "" {
		parts = append(parts, "## Custom captain instructions\n"+custom)
	}
	if inst := strings.TrimSpace(thread.CaptainInstructions); inst != "" {
		parts = append(parts, "## Captain instructions (this captain)\n"+inst)
	}
	if crewInst := strings.TrimSpace(thread.CaptainCrewInstructions); crewInst != "" {
		parts = append(parts, "## Crew instructions (inherited by your team)\n"+crewInst)
	}
	return strings.Join(parts, "\n\n")
}

func (m *Manager) readCaptainCustomInstructions() string {
	if m.dataDir == "" {
		return ""
	}
	raw, err := os.ReadFile(filepath.Join(m.dataDir, "captain-instructions.md"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(raw))
}

func truncateRunes(s string, max int) string {
	if max <= 0 {
		return ""
	}
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max]) + "…"
}
