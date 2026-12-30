package automation

import (
	"context"
	"errors"
	"log"
	"slices"
	"strconv"
	"strings"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/mesh/peerapi"
	"github.com/migueel15/dory/internal/runtime"
)

// SenderPrefix marks, in sender_thread_id, a message written by a rule.
const SenderPrefix = "automation:"

// actionError says what to do with a run whose action did not happen.
type actionError struct {
	reason string
	wait   bool   // retry later
	finish string // end the subscription with this reason
}

func (e *actionError) Error() string { return e.reason + e.finish }

func isNotFound(err error) bool {
	e := apperr.As(err)
	return errors.Is(err, data.ErrNotFound) || (e != nil && e.Code == apperr.NotFound)
}

// failure tells a definitive refusal from an answer worth retrying: an
// unreachable node, a busy thread or anything ambiguous.
func failure(err error) error {
	if errors.Is(err, runtime.ErrNotFound) {
		return &actionError{reason: "El hilo ya no existe"}
	}
	if e := apperr.As(err); e != nil {
		switch e.Code {
		case apperr.Invalid, apperr.NotFound, apperr.Forbidden, apperr.ProviderUnavailable:
			return &actionError{reason: e.Error()}
		}
		return &actionError{reason: e.Error(), wait: true}
	}
	return err
}

func (s *Service) act(ctx context.Context, a Automation, r *run, index int) error {
	act := a.Actions[index]
	switch act.Kind {
	case ActionNotify:
		s.notify(ctx, a, *r, index, act.Instructions)
		return nil
	case ActionThread:
		return s.resume(ctx, a, r, index, act)
	case ActionNewThread:
		return s.spawn(ctx, a, r, index, act)
	}
	return &actionError{reason: "Acción desconocida"}
}

func (s *Service) notify(ctx context.Context, a Automation, r run, index int, note string) {
	if s.Notices == nil {
		return
	}
	body := "«" + a.Name + "»: "
	if r.Test {
		body = "(prueba) " + body
	}
	url := ""
	if len(r.Events) > 0 {
		e := r.Events[len(r.Events)-1]
		body += summary(e)
		if e.Repo != "" && e.Number != 0 {
			url = "/github/" + e.Repo + "/pulls/" + strconv.Itoa(e.Number)
		}
	}
	if note = strings.TrimSpace(note); note != "" {
		body += " — " + clip(note, 200)
	}
	if thread := a.ThreadID; thread != "" {
		url = "/threads/" + thread
	} else if r.ThreadID != "" {
		url = "/threads/" + r.ThreadID
	}
	s.Notices.Emit(ctx, "automation.run", r.ID, strconv.Itoa(index), body, url)
}

func (s *Service) target(ctx context.Context, r *run, index int, node, thread string) error {
	r.TargetAction, r.NodeID, r.ThreadID = index, node, thread
	_, err := s.db().ExecContext(ctx, `UPDATE automation_runs SET target_action = ?, node_id = ?, thread_id = ? WHERE id = ?`, index, node, thread, r.ID)
	return err
}

// send delivers the message of an action. Its id derives from the run, so the
// owner of the thread ignores it if it already queued or saved it.
func (s *Service) send(ctx context.Context, a Automation, r *run, index int, node, thread string) error {
	id := derived("message", r.ID, strconv.Itoa(index))
	text := message(a, a.Actions[index], r.Events)
	sender := SenderPrefix + a.ID
	if node != s.Node {
		return s.Peers.SendMessage(ctx, node, thread, peerapi.SendMessageRequest{Text: text, SenderThreadID: sender, MessageID: id})
	}
	if err := s.Threads.AwaitPreparation(ctx, thread); err != nil {
		return err
	}
	if a.Actions[index].FreshSession {
		if clearer, ok := s.Runtime.(interface{ Clear(context.Context, string) error }); ok {
			if err := clearer.Clear(ctx, thread); err != nil {
				return err
			}
		}
	}
	return s.Runtime.SendFrom(runtime.WithMessageID(ctx, id), thread, sender, text)
}

func (s *Service) resume(ctx context.Context, a Automation, r *run, index int, act Action) error {
	t, err := s.Store.ThreadIncludingArchived(ctx, act.ThreadID)
	gone := ""
	switch {
	case isNotFound(err):
		gone = "El hilo ya no existe"
	case err != nil:
		return err
	case t.ArchivedAt != nil:
		gone = "El hilo está archivado"
	}
	if gone != "" {
		if a.ThreadID != "" {
			return &actionError{finish: gone}
		}
		return &actionError{reason: gone}
	}
	if err := s.target(ctx, r, index, t.NodeID, t.ID); err != nil {
		return err
	}
	if err := s.send(ctx, a, r, index, t.NodeID, t.ID); err != nil {
		return failure(err)
	}
	return nil
}

func (s *Service) spawn(ctx context.Context, a Automation, r *run, index int, act Action) error {
	nt := act.NewThread
	if nt == nil {
		return &actionError{reason: "Falta la configuración del hilo nuevo"}
	}
	if nt.ReuseThread && r.TargetAction != index {
		var prev string
		_ = s.db().QueryRowContext(ctx, `SELECT thread_id FROM automation_runs WHERE automation_id = ? AND thread_id != '' AND id != ? ORDER BY created_at DESC LIMIT 1`, a.ID, r.ID).Scan(&prev)
		if prev != "" {
			if t, err := s.Store.ThreadIncludingArchived(ctx, prev); err == nil && t.ArchivedAt == nil {
				reused := act
				reused.Kind = ActionThread
				reused.ThreadID = prev
				return s.resume(ctx, a, r, index, reused)
			}
		}
	}
	// The node is chosen once and stored before calling: after an ambiguous
	// answer only that node may be asked again.
	if r.TargetAction != index {
		candidates := nt.Nodes
		if len(candidates) == 0 {
			candidates = []string{s.Node}
		}
		nodes := s.Nodes(ctx)
		node := ""
		for _, id := range candidates {
			if id == s.Node || slices.ContainsFunc(nodes, func(n Node) bool { return n.ID == id && n.Online }) {
				node = id
				break
			}
		}
		if node == "" {
			return &actionError{reason: "Ninguna de las máquinas elegidas está conectada", wait: true}
		}
		if err := s.target(ctx, r, index, node, derived("thread", r.ID, strconv.Itoa(index))); err != nil {
			return err
		}
	}
	title := nt.Title
	if title == "" {
		title = a.Name
	}
	var project *string
	if nt.ProjectID != "" {
		project = &nt.ProjectID
	}
	// DeferStart creates the thread without a turn, so the message below keeps
	// its sender.
	_, err := s.Threads.Create(ctx, app.CreateThread{Node: r.NodeID, CreateThreadRequest: peerapi.CreateThreadRequest{
		ThreadID: r.ThreadID, ProjectID: project, Provider: nt.Provider, Model: nt.Model, Effort: nt.Effort,
		Mode: nt.Mode, RuntimeMode: nt.RuntimeMode, Title: title, Worktree: nt.Worktree,
		Text: message(a, act, r.Events), DeferStart: true,
	}})
	if err != nil {
		return failure(err)
	}
	if nt.GroupID != "" {
		if _, err := s.Threads.ManageGroups(ctx, s.Store, app.ThreadGroupAction{
			Action: "assign", GroupID: nt.GroupID, ThreadID: r.ThreadID,
		}); err != nil {
			log.Printf("automation: assign thread %s to group %s: %v", r.ThreadID, nt.GroupID, err)
		}
	}
	if err := s.send(ctx, a, r, index, r.NodeID, r.ThreadID); err != nil {
		// The thread may not have replicated or finished preparing yet.
		if r.NodeID != s.Node {
			return &actionError{reason: err.Error(), wait: true}
		}
		return failure(err)
	}
	return nil
}
