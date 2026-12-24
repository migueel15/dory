package app

import (
	"context"
	"os"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/domain/threadmode"
	"github.com/migueel15/dory/internal/mesh/peerapi"
)

// SideChat asks for a side chat. Text, when set, is its first message.
type SideChat struct {
	ThreadID string `json:"thread_id"`
	Text     string `json:"text,omitempty"`
}

// OpenSide creates a side chat of a thread of this node, with its project,
// folder, model and permissions. It starts no turn without a text.
func (s *Threads) OpenSide(ctx context.Context, hostID string, in SideChat) (data.Thread, error) {
	host, err := s.Store.Thread(ctx, hostID)
	if err != nil {
		return data.Thread{}, err
	}
	if host.SideOf != nil || host.ParentID != nil {
		return data.Thread{}, data.ErrInvalid.Msgf("a side chat or a subagent cannot open side chats")
	}
	started, err := s.Runtime.HasUserMessage(ctx, host.ID)
	if err != nil {
		return data.Thread{}, err
	}
	if !started {
		return data.Thread{}, data.ErrInvalid.Msgf("send the first message before opening a side chat")
	}
	s.prepMu.Lock()
	pending := s.pendingPrep[host.ID]
	s.prepMu.Unlock()
	if pending != nil {
		select {
		case <-pending.done:
		default:
			return data.Thread{}, apperr.New(apperr.Busy, "the thread is still preparing its environment")
		}
	}
	if threadmode.ProfileFor(threadmode.Of(host.Mode)).Workspace {
		dir, err := s.Runtime.Dir(ctx, host.ID)
		if err != nil {
			return data.Thread{}, err
		}
		if info, err := os.Stat(dir); err != nil || !info.IsDir() {
			return data.Thread{}, apperr.New(apperr.NotFound, "the thread's working directory no longer exists")
		}
	}
	return s.Create(ctx, CreateThread{
		Node: s.Node,
		Side: &host,
		CreateThreadRequest: peerapi.CreateThreadRequest{
			ThreadID: in.ThreadID, Text: strings.TrimSpace(in.Text),
			ProjectID: host.ProjectID, Inherit: &host, Mode: host.Mode,
		},
	})
}
