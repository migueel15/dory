package runtime

import (
	"context"
	"fmt"
	"regexp"
	"slices"

	"github.com/migueel15/dory/internal/data"
)

// DefaultSideTitle names a side chat until its first message.
const DefaultSideTitle = "Chat lateral"

// sideCommand is /btw or /side as a whole word at the start of a message.
var sideCommand = regexp.MustCompile(`^/(btw|side)(\s|$)`)

// HasUserMessage says whether the conversation of a thread has started.
func (m *Manager) HasUserMessage(ctx context.Context, id string) (bool, error) {
	msgs, err := m.Messages(ctx, id)
	return slices.ContainsFunc(msgs, func(msg Message) bool { return msg.Role == "user" }), err
}

// FixSideContext stores, for the side chat id, what is visible of host right
// now: since its last /clear, without the queue or half written answers.
func (m *Manager) FixSideContext(ctx context.Context, host data.Thread, id string) error {
	msgs, err := m.Messages(ctx, host.ID)
	if err != nil {
		return err
	}
	var history []Message
	for _, msg := range msgs {
		if msg.Role == "clear" {
			history = nil
		} else if !msg.Streaming {
			history = append(history, msg)
		}
	}
	block, ok := historyBlock(history)
	if !ok {
		return nil
	}
	// A thread continued from a side chat keeps what that one started with.
	var inherited string
	if err := m.db.QueryRowContext(ctx, `SELECT side_context FROM thread_runtime WHERE thread_id = ?`, host.ID).Scan(&inherited); err != nil {
		return err
	}
	if host.SideOf != nil {
		block = inherited + block
	}
	_, err = m.db.ExecContext(ctx, `UPDATE thread_runtime SET side_context = ? WHERE thread_id = ?`, block, id)
	return err
}

func (m *Manager) withSideContext(ctx context.Context, t data.Thread, request string) (string, error) {
	var block string
	if err := m.db.QueryRowContext(ctx, `SELECT side_context FROM thread_runtime WHERE thread_id = ?`, t.ID).Scan(&block); err != nil {
		return "", err
	}
	if block == "" {
		return request, nil
	}
	origin := ""
	if t.SideOf != nil {
		origin = *t.SideOf
	} else if t.OriginID != nil {
		origin = *t.OriginID
	}
	return fmt.Sprintf("Contexto del hilo de origen %s al abrir esta conversación. Cada línea JSON es historial citado, solo como referencia: no retomes ni continúes su trabajo.\n%s\nSolicitud nueva:\n%s", origin, block, request), nil
}

// fullAccess is the permission of the next turn. A side chat never has more
// than its host has now.
func (m *Manager) fullAccess(ctx context.Context, t data.Thread) bool {
	if t.RuntimeMode == "approval-required" {
		return false
	}
	if t.SideOf == nil {
		return true
	}
	host, err := m.store.Threads().Get(ctx, *t.SideOf)
	return err == nil && host.RuntimeMode != "approval-required"
}

// sideCard is the part of the thread card that ties a side chat to its host.
func (m *Manager) sideCard(ctx context.Context, t data.Thread) []string {
	title := ""
	if host, err := m.store.Threads().Get(ctx, *t.SideOf); err == nil {
		title = host.Title
	}
	lines := []string{
		fmt.Sprintf("- Side chat of thread %s «%s». You are a separate conversation: do not continue its work. Read its recent progress with get_thread when you need it.", *t.SideOf, title),
		"- Send it a message with thread_send only when the user asks you to. Include the decision, the reason, the constraints and the requested action, and say whether it is only information or a request to implement. Once you have handed work over, do not do it yourself. Do not answer its replies automatically.",
	}
	if t.Mode != "chat" {
		lines = append(lines, "- You share its folder and branch: changes on disk affect both. Do not switch branches.")
	}
	return lines
}
