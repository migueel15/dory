package app

import (
	"context"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/runtime"
)

type captainRuntime interface {
	Running(threadID string) bool
	ResetCaptainSession(ctx context.Context, threadID string) error
	RecordSystemMessage(ctx context.Context, threadID, code, text string, params map[string]any)
	QueueCaptainNotice(ctx context.Context, captainID string, notice runtime.CaptainNotice) error
	ScheduleCaptainWake(captainID string)
}

func (s *Threads) captainRT() (captainRuntime, bool) {
	rt, ok := s.Runtime.(captainRuntime)
	return rt, ok
}

// SetCaptain promotes or demotes a thread as a captain. Demoting releases all
// threads assigned via captain_id so none are left orphaned.
func (s *Threads) SetCaptain(ctx context.Context, id string, enable bool) (data.Thread, error) {
	t, err := s.Store.Thread(ctx, id)
	if err != nil {
		return data.Thread{}, err
	}
	if enable {
		if err := runtime.CanBeCaptain(t); err != nil {
			return data.Thread{}, err
		}
		if runtime.IsCaptain(t) {
			return t, nil
		}
		promoted := time.Now().UTC().Format(time.RFC3339Nano)
		updated, err := s.Store.PatchThread(ctx, id, data.Fields{
			"captain_promoted_at": promoted,
			"captain_status":      "",
		})
		if err != nil {
			return data.Thread{}, err
		}
		if updated.NodeID == s.Node {
			if rt, ok := s.captainRT(); ok {
				_ = rt.ResetCaptainSession(ctx, id)
				rt.RecordSystemMessage(ctx, id, "captain.promoted", "Promovido a capitán", nil)
			}
		}
		return updated, nil
	}

	if !runtime.IsCaptain(t) {
		return t, nil
	}
	crew, err := s.Store.AssignedCrewThreads(ctx, id, false)
	if err != nil {
		return data.Thread{}, err
	}
	for _, member := range crew {
		if _, err := s.Store.PatchThread(ctx, member.ID, data.Fields{"captain_id": nil}); err != nil {
			return data.Thread{}, err
		}
	}
	updated, err := s.Store.PatchThread(ctx, id, data.Fields{
		"captain_promoted_at": nil,
		"captain_status":      "",
	})
	if err != nil {
		return data.Thread{}, err
	}
	if updated.NodeID == s.Node {
		if rt, ok := s.captainRT(); ok {
			_ = rt.ResetCaptainSession(ctx, id)
			rt.RecordSystemMessage(ctx, id, "captain.demoted", "Rol de capitán desactivado", nil)
		}
	}
	return updated, nil
}

// AssignCaptain assigns a thread to a captain (or releases it when captainID
// is empty), queuing notices and scheduling wakeups for local captains.
func (s *Threads) AssignCaptain(ctx context.Context, threadID, captainID string) (data.Thread, error) {
	t, err := s.Store.Thread(ctx, threadID)
	if err != nil {
		return data.Thread{}, err
	}
	if t.ArchivedAt != nil {
		return data.Thread{}, data.ErrInvalid.Msgf("an archived thread cannot be assigned to a captain")
	}
	if t.SideOf != nil {
		return data.Thread{}, data.ErrInvalid.Msgf("a side chat cannot be assigned to a captain")
	}
	if t.ParentID != nil {
		return data.Thread{}, data.ErrInvalid.Msgf("a subagent thread cannot be assigned to a captain")
	}
	if runtime.IsCaptain(t) {
		return data.Thread{}, data.ErrInvalid.Msgf("a captain cannot be assigned to another captain")
	}

	prevCaptainID := ""
	if t.CaptainID != nil {
		prevCaptainID = *t.CaptainID
	}

	if captainID == "" {
		updated, err := s.Store.PatchThread(ctx, threadID, data.Fields{"captain_id": nil})
		if err != nil {
			return data.Thread{}, err
		}
		if prevCaptainID != "" {
			if prev, err := s.Store.Thread(ctx, prevCaptainID); err == nil && prev.NodeID == s.Node {
				if rt, ok := s.captainRT(); ok {
					_ = rt.QueueCaptainNotice(ctx, prevCaptainID, runtime.CaptainNotice{Kind: "returned", ThreadID: t.ID, Title: t.Title})
					rt.ScheduleCaptainWake(prevCaptainID)
				}
			}
		}
		return updated, nil
	}

	if captainID == threadID {
		return data.Thread{}, data.ErrInvalid.Msgf("a thread cannot be its own captain")
	}
	capThread, err := s.Store.Thread(ctx, captainID)
	if err != nil {
		return data.Thread{}, err
	}
	if capThread.ArchivedAt != nil {
		return data.Thread{}, data.ErrInvalid.Msgf("an archived captain cannot manage threads")
	}
	if !runtime.IsCaptain(capThread) {
		return data.Thread{}, data.ErrInvalid.Msgf("target thread is not a captain")
	}
	if prevCaptainID == captainID {
		return t, nil
	}

	updated, err := s.Store.PatchThread(ctx, threadID, data.Fields{"captain_id": captainID})
	if err != nil {
		return data.Thread{}, err
	}
	if prevCaptainID != "" && prevCaptainID != captainID {
		if prev, err := s.Store.Thread(ctx, prevCaptainID); err == nil && prev.NodeID == s.Node {
			if rt, ok := s.captainRT(); ok {
				_ = rt.QueueCaptainNotice(ctx, prevCaptainID, runtime.CaptainNotice{Kind: "returned", ThreadID: t.ID, Title: t.Title})
				rt.ScheduleCaptainWake(prevCaptainID)
			}
		}
	}
	if capThread.NodeID == s.Node {
		if rt, ok := s.captainRT(); ok {
			_ = rt.QueueCaptainNotice(ctx, captainID, runtime.CaptainNotice{Kind: "assigned", ThreadID: t.ID, Title: t.Title})
			rt.ScheduleCaptainWake(captainID)
		}
	}
	return updated, nil
}

// SetCaptainInstructions updates a captain's own instructions and/or its crew
// instructions. If the captain is on this node and not currently running, its
// session is reset so the next turn loads the fresh instructions into
// Turn.Instructions. Running captains and crew threads receive the update as a
// delta on their next turn.
func (s *Threads) SetCaptainInstructions(ctx context.Context, id string, instructions, crewInstructions *string) (data.Thread, error) {
	t, err := s.Store.Thread(ctx, id)
	if err != nil {
		return data.Thread{}, err
	}
	if !runtime.IsCaptain(t) {
		return data.Thread{}, data.ErrInvalid.Msgf("target thread is not a captain")
	}
	fields := data.Fields{}
	if instructions != nil {
		fields["captain_instructions"] = strings.TrimSpace(*instructions)
	}
	if crewInstructions != nil {
		fields["captain_crew_instructions"] = strings.TrimSpace(*crewInstructions)
	}
	if len(fields) == 0 {
		return t, nil
	}
	updated, err := s.Store.PatchThread(ctx, id, fields)
	if err != nil {
		return data.Thread{}, err
	}
	if updated.NodeID == s.Node {
		if rt, ok := s.captainRT(); ok && !rt.Running(id) {
			_ = rt.ResetCaptainSession(ctx, id)
		}
	}
	return updated, nil
}
