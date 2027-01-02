package mcp

import (
	"context"
	"net/http"
	"net/url"
	"slices"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/runtime"
)

const (
	resultChars      = 4000
	messagePageChars = 16000
	getThreadHelp    = "Read a local or remote thread (default: this one), its model, status, queue, children and visible messages. Previews clip at 4000 characters. For full text, pass a message id or last_result_id as message_id, then use next_offset as offset until absent."
)

type getThreadInput struct {
	ThreadID  string `json:"thread_id,omitempty"`
	Messages  int    `json:"messages,omitempty" jsonschema:"Last visible messages to return; default 5"`
	BeforeID  string `json:"before_id,omitempty" jsonschema:"Use next_before_id for the previous window, excluding this message"`
	MessageID string `json:"message_id,omitempty" jsonschema:"Read only this visible message in pages of 16000 Unicode characters; omit messages and before_id"`
	Offset    int    `json:"offset,omitempty" jsonschema:"Zero-based Unicode character offset for message_id; default 0"`
}

func getThread(ctx context.Context, s *Deps, in getThreadInput) (any, error) {
	if in.MessageID != "" && (in.BeforeID != "" || in.Messages != 0) {
		return nil, apperr.New(apperr.Invalid, "message_id cannot be combined with before_id or messages")
	}
	if in.Offset < 0 || (in.Offset != 0 && in.MessageID == "") {
		return nil, apperr.New(apperr.Invalid, "offset must be non-negative and requires message_id")
	}
	id, err := target(ctx, in.ThreadID)
	if err != nil {
		return nil, err
	}
	t, err := s.Store.Threads().Get(ctx, id)
	if err != nil {
		return nil, err
	}
	m := s.Runtime
	local := t.NodeID == s.Node.ID
	var msgs []runtime.Message
	switch {
	case !local:
		msgs, err = remoteMessages(ctx, s.PeerClient.Call, t, in.MessageID)
	case in.MessageID != "":
		msgs, err = m.MessagesByID(ctx, id, []string{in.MessageID})
	default:
		msgs, err = m.Messages(ctx, id)
	}
	// Keep replicated metadata available even if the owner is offline.
	if err != nil && (local || in.MessageID != "" || in.BeforeID != "") {
		return nil, err
	}
	msgs = slices.DeleteFunc(msgs, func(msg runtime.Message) bool {
		return msg.ThreadID != id || (msg.Role != "user" && msg.Role != "assistant")
	})
	if in.MessageID != "" {
		if len(msgs) != 1 || msgs[0].ID != in.MessageID {
			return nil, apperr.New(apperr.NotFound, "message_id not found in visible thread messages")
		}
		return messagePage(msgs[0], in.Offset)
	}
	out := threadSummary(ctx, m, t)
	children, _ := s.Store.Threads().List(ctx, data.Filter{Fields: map[string]any{"parent_id": id}, Limit: 100})
	kids := make([]map[string]any, len(children))
	for i, child := range children {
		kids[i] = threadSummary(ctx, m, child)
	}
	out["children"] = kids
	if err != nil {
		out["messages"], out["messages_error"] = []any{}, apperr.Format(err)
		return out, nil
	}
	if local {
		out["running"], out["queue_length"], out["pending_settings"] = m.Running(id), len(m.Queue(id)), m.Pending(id)
	}
	return threadPreviews(out, msgs, in)
}

func threadPreviews(out map[string]any, msgs []runtime.Message, in getThreadInput) (map[string]any, error) {
	if in.BeforeID != "" {
		end := slices.IndexFunc(msgs, func(msg runtime.Message) bool { return msg.ID == in.BeforeID })
		if end < 0 {
			return nil, apperr.New(apperr.NotFound, "before_id not found in visible thread messages")
		}
		msgs = msgs[:end]
	} else {
		// last_result can precede the requested window.
		for _, msg := range slices.Backward(msgs) {
			if msg.Role == "assistant" {
				out["last_result_id"] = msg.ID
				out["last_result"], out["last_result_chars"], out["last_result_truncated"] = clip(msg.Text)
				break
			}
		}
	}
	n := in.Messages
	if n <= 0 {
		n = 5
	}
	if len(msgs) > n {
		msgs = msgs[len(msgs)-n:]
		out["next_before_id"] = msgs[0].ID
	}
	visible := make([]map[string]any, len(msgs))
	for i, msg := range msgs {
		text, chars, truncated := clip(msg.Text)
		visible[i] = map[string]any{
			"id": msg.ID, "role": msg.Role, "created_at": msg.CreatedAt,
			"text": text, "chars": chars, "truncated": truncated,
		}
	}
	out["messages"] = visible
	return out, nil
}

// Count Unicode code points and locate byte boundaries without allocating
// a rune slice for the entire document on each page.
func messageSlice(text string, offset, limit int) (string, int, bool) {
	start, end, chars := len(text), len(text), 0
	for pos := range text {
		switch chars {
		case offset:
			start = pos
		case offset + limit:
			end = pos
		}
		chars++
	}
	return text[start:end], chars, end < len(text)
}

func clip(text string) (string, int, bool) {
	preview, chars, truncated := messageSlice(text, 0, resultChars)
	if truncated {
		preview += "…"
	}
	return preview, chars, truncated
}

func messagePage(msg runtime.Message, offset int) (map[string]any, error) {
	text, chars, truncated := messageSlice(msg.Text, offset, messagePageChars)
	if offset > chars {
		return nil, apperr.New(apperr.Invalid, "offset exceeds message length")
	}
	out := map[string]any{
		"thread_id": msg.ThreadID, "message_id": msg.ID, "role": msg.Role, "created_at": msg.CreatedAt,
		"text": text, "offset": offset, "chars": chars, "truncated": truncated,
	}
	if truncated {
		out["next_offset"] = offset + messagePageChars
	}
	return out, nil
}

type peerCall func(ctx context.Context, node, method, path string, in, out any) error

// The light view preserves user and assistant text. For a single message
// request only its ID, so subsequent pages never fetch the entire history.
func remoteMessages(ctx context.Context, call peerCall, t data.Thread, messageID string) ([]runtime.Message, error) {
	path := "/api/threads/" + url.PathEscape(t.ID)
	if messageID != "" {
		var msgs []runtime.Message
		err := call(ctx, t.NodeID, http.MethodGet, path+"/messages?id="+url.QueryEscape(messageID), nil, &msgs)
		return msgs, err
	}
	var view struct {
		Messages []runtime.Message `json:"messages"`
	}
	if err := call(ctx, t.NodeID, http.MethodGet, path+"?view=light", nil, &view); err != nil {
		return nil, err
	}
	return view.Messages, nil
}
