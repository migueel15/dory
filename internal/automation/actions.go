package automation

import (
	"context"
	"errors"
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
	wait   bool // retry later
	skip   bool
	pause  bool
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
		case apperr.ProviderUnavailable:
			return &actionError{reason: e.Error(), pause: true}
		case apperr.Invalid, apperr.NotFound, apperr.Forbidden:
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
		if clearer, ok := s.Runtime.(interface {
			Clear(context.Context, string) error
		}); ok {
			if err := clearer.Clear(ctx, thread); err != nil {
				return err
			}
		}
	}
	return s.Runtime.SendFrom(runtime.WithMessageID(ctx, id), thread, sender, text)
}

func (s *Service) resume(ctx context.Context, a Automation, r *run, index int, act Action) error {
	t, gone, err := s.threadState(ctx, act.ThreadID)
	if err != nil {
		return err
	}
	if gone || t.ArchivedAt != nil {
		if a.ThreadID != "" {
			return &actionError{finish: "El hilo ya no está activo"}
		}
		return &actionError{skip: true, reason: "Se omitió un destino eliminado o archivado"}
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
	if nt.ProjectID != "" {
		if _, err := s.Store.Projects().Get(ctx, nt.ProjectID); err != nil {
			return &actionError{wait: true, reason: "Esperando la sincronización del proyecto"}
		}
	}
	// A stored target may be a retry of an ambiguous Create. Only retry
	// creation with the same ID on the same node, never for a missing replica
	// of a conversation we previously confirmed.
	id := derived("thread", r.ID, strconv.Itoa(index))
	if nt.ReuseThread && act.BoundThreadID != "" {
		t, gone, err := s.threadState(ctx, act.BoundThreadID)
		if err != nil {
			return err
		}
		if !gone && t.ArchivedAt == nil && sameProject(t, nt.ProjectID) {
			if err := s.target(ctx, r, index, t.NodeID, t.ID); err != nil {
				return err
			}
			return s.deliver(ctx, a, r, index, nt.GroupID)
		}
		if r.TargetAction == index && r.ThreadID == act.BoundThreadID {
			id = derived("replacement", r.ID, r.ThreadID)
			r.TargetAction = -1
		}
	}
	if r.TargetAction == index {
		t, gone, err := s.threadState(ctx, r.ThreadID)
		if gone || (err == nil && (t.ArchivedAt != nil || !sameProject(t, nt.ProjectID))) {
			id = derived("replacement", r.ID, r.ThreadID)
			r.TargetAction = -1
		} else if err == nil {
			return s.bindAndDeliver(ctx, a, r, index)
		} else if _, ok := err.(*actionError); !ok {
			return err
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
		if err := s.target(ctx, r, index, node, id); err != nil {
			return err
		}
	}
	if r.NodeID == s.Node && nt.Worktree != nil && *nt.Worktree {
		if err := s.checkWorktree(ctx, r.NodeID, nt.ProjectID); err != nil {
			if e := apperr.As(err); e != nil && e.Code == apperr.Invalid {
				return &actionError{reason: e.Error(), pause: true}
			}
			return failure(err)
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
		if e := apperr.As(err); e != nil && e.Code == apperr.Invalid {
			return &actionError{reason: "Revisa la configuración del hilo. " + e.Error(), pause: true}
		}
		return failure(err)
	}
	return s.bindAndDeliver(ctx, a, r, index)
}

func sameProject(t data.Thread, project string) bool {
	return (t.ProjectID == nil && project == "") || (t.ProjectID != nil && *t.ProjectID == project)
}

func (s *Service) bindAndDeliver(ctx context.Context, a Automation, r *run, index int) error {
	nt := a.Actions[index].NewThread
	if nt.ReuseThread && a.Actions[index].BoundThreadID != r.ThreadID {
		a.Actions[index].BoundThreadID = r.ThreadID
		if _, err := s.saveActions(ctx, a); err != nil {
			return err
		}
	}
	return s.deliver(ctx, a, r, index, nt.GroupID)
}

func (s *Service) deliver(ctx context.Context, a Automation, r *run, index int, group string) error {
	if group != "" {
		if _, err := s.Threads.ManageGroups(ctx, s.Store, app.ThreadGroupAction{
			Action: "assign", GroupID: group, ThreadID: r.ThreadID, Recover: true,
		}); err != nil {
			return &actionError{wait: true, reason: "No se pudo asignar el hilo al grupo. Se reintentará. " + err.Error()}
		}
	}
	if err := s.send(ctx, a, r, index, r.NodeID, r.ThreadID); err != nil {
		// The thread may not have replicated or finished preparing yet.
		if e := apperr.As(err); e != nil && e.Code == apperr.ProviderUnavailable {
			return failure(err)
		}
		if r.NodeID != s.Node {
			return &actionError{reason: err.Error(), wait: true}
		}
		return failure(err)
	}
	return nil
}
