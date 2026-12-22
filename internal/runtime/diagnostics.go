package runtime

import (
	"context"
	"errors"
	"github.com/migueel15/dory/internal/mesh/peerapi"
	"regexp"
	"time"
)

type originKey struct{}

// WithOrigin binds a UI request to one document. Never persist it in history.
func WithOrigin(ctx context.Context, client *peerapi.ClientSnapshot) context.Context {
	if client == nil || len(client.Window) != 64 {
		return ctx
	}
	if len(client.Failures) > 10 {
		client.Failures = client.Failures[:10]
	}
	return context.WithValue(ctx, originKey{}, client)
}

type messageIDKey struct{}

// messageIDs is what a client may use to name a message.
var messageIDs = regexp.MustCompile(`^[A-Za-z0-9-]{16,64}$`)

// WithMessageID names the message a client sends, so repeating the request
// after a lost answer does not send it twice. An invalid id is ignored.
func WithMessageID(ctx context.Context, id string) context.Context {
	if !messageIDs.MatchString(id) {
		return ctx
	}
	return context.WithValue(ctx, messageIDKey{}, id)
}

// messageRunID is the run of the message a client named, or a new one.
func messageRunID(ctx context.Context) (run string, named bool) {
	if id, ok := ctx.Value(messageIDKey{}).(string); ok {
		return "run-" + id, true
	}
	return newRunID(), false
}

func (m *Manager) ClientFailures(thread string) []peerapi.ClientFailure {
	v := m.view(thread)
	if v.State.busy() && v.origin != nil {
		return v.origin.Failures
	}
	return nil
}

type captureRequest struct {
	thread string
	origin *peerapi.ClientSnapshot
	result chan []byte
}

func (m *Manager) CaptureClient(ctx context.Context, thread string, notify func(string, string, any)) ([]byte, error) {
	v := m.view(thread)
	if v.State == stateStopping || !v.State.busy() || v.origin == nil || notify == nil {
		return nil, errors.New("no originating Dory window for this turn")
	}
	id := newRunID()
	req := &captureRequest{thread, v.origin, make(chan []byte, 1)}
	m.captures.Store(id, req)
	defer m.captures.Delete(id)
	// Only the routing prefix travels through the shared change stream.
	notify("client_capture", thread, map[string]string{"target": v.origin.Window[:32], "request": id})
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(45 * time.Second):
		return nil, errors.New("the originating window did not respond in time")
	case png := <-req.result:
		if len(png) == 0 {
			return nil, errors.New("capture cancelled or unavailable on this client. On the web it needs HTTPS or localhost and a desktop browser with Capture Handle, such as Chrome or Edge (Safari and Firefox lack it). Dory Desktop captures natively")
		}
		return png, nil
	}
}

func (m *Manager) DeliverCapture(thread, id, client string, png []byte) bool {
	value, ok := m.captures.Load(id)
	if !ok {
		return false
	}
	req := value.(*captureRequest)
	v := m.view(thread)
	if req.thread != thread || req.origin.Window != client || v.State == stateStopping || !v.State.busy() || v.origin != req.origin {
		return false
	}
	select {
	case req.result <- png:
		return true
	default:
		return false
	}
}

// RecentFailures returns only structured metadata, never raw provider output.
func (m *Manager) RecentFailures(ctx context.Context) ([]map[string]string, error) {
	rows, err := m.db.QueryContext(ctx, `SELECT thread_id,created_at,role,code FROM thread_messages WHERE status='failed' ORDER BY seq DESC LIMIT 20`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]string{}
	for rows.Next() {
		var thread, at, role, code string
		if err := rows.Scan(&thread, &at, &role, &code); err != nil {
			return nil, err
		}
		if code == "" {
			code = role + ".failed"
		}
		out = append(out, map[string]string{"thread_id": thread, "at": at, "code": code})
	}
	return out, rows.Err()
}
