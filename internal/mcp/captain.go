package mcp

import (
	"context"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/mcp/toolindex"
	"github.com/migueel15/dory/internal/runtime"
)

func addCaptainTools(ts *toolset, s *Deps) {
	ts.group("captain", toolindex.ScopeCaptain)

	type messageUserIn struct {
		Message   string             `json:"message" jsonschema:"Visible message to publish to the user"`
		Questions []runtime.Question `json:"questions,omitempty" jsonschema:"Optional asynchronous questions for the user"`
	}
	add(ts, "captain_message_user", "Send a visible message to the user on the clean captain channel, optionally attaching asynchronous questions.", func(ctx context.Context, in messageUserIn) (any, error) {
		id, err := threadID(ctx, "")
		if err != nil {
			return nil, err
		}
		if s.Runtime == nil {
			return nil, apperr.New(apperr.Invalid, "runtime is not available")
		}
		msg, reqID, err := s.Runtime.CaptainMessageUser(ctx, id, in.Message, in.Questions)
		if err != nil {
			return nil, err
		}
		out := map[string]any{"message_id": msg.ID}
		if reqID != "" {
			out["request_id"] = reqID
		}
		return out, nil
	})

	type statusUpdateIn struct {
		Status string `json:"status" jsonschema:"Short status line (35 characters or fewer recommended)"`
	}
	add(ts, "captain_status_update", "Update the short status line shown for this captain thread.", func(ctx context.Context, in statusUpdateIn) (any, error) {
		id, err := threadID(ctx, "")
		if err != nil {
			return nil, err
		}
		if s.Runtime == nil {
			return nil, apperr.New(apperr.Invalid, "runtime is not available")
		}
		status, err := s.Runtime.SetCaptainStatus(ctx, id, in.Status)
		if err != nil {
			return nil, err
		}
		return map[string]any{"status": status}, nil
	})

	type captainThreadIn struct {
		Action   string `json:"action" jsonschema:"list, take_over or give_back"`
		ThreadID string `json:"thread_id,omitempty" jsonschema:"Target thread ID for take_over or give_back"`
	}
	add(ts, "captain_thread", "Manage this captain's crew: list assigned/child threads, take_over an existing thread, or give_back a crew thread.", func(ctx context.Context, in captainThreadIn) (any, error) {
		id, err := threadID(ctx, "")
		if err != nil {
			return nil, err
		}
		switch in.Action {
		case "list":
			if s.Store == nil {
				return nil, apperr.New(apperr.Invalid, "store is not available")
			}
			crew, err := s.Store.CrewThreads(ctx, id, false)
			if err != nil {
				return nil, err
			}
			items := make([]map[string]any, 0, len(crew))
			for _, c := range crew {
				item := map[string]any{
					"id":                c.ID,
					"title":             c.Title,
					"status":            c.Status,
					"project_id":        c.ProjectID,
					"branch":            c.Branch,
					"model":             c.Model,
					"pending_questions": c.PendingQuestions,
					"node_id":           c.NodeID,
				}
				if c.NodeID == s.Node.ID && s.Runtime != nil {
					if reqs, err := s.Runtime.Requests(ctx, c.ID); err == nil && len(reqs) > 0 {
						pending := make([]map[string]any, 0, len(reqs))
						for _, req := range reqs {
							entry := map[string]any{
								"request_id": req.ID,
								"kind":       req.Kind,
							}
							if req.Kind == "secret" {
								if req.Secret != nil {
									entry["label"] = req.Secret.Label
									entry["reason"] = req.Secret.Reason
								}
							} else {
								entry["questions"] = req.Questions
							}
							pending = append(pending, entry)
						}
						item["pending_requests"] = pending
					}
				}
				items = append(items, item)
			}
			return map[string]any{"crew": items}, nil
		case "take_over":
			if s.Threads == nil {
				return nil, apperr.New(apperr.Invalid, "thread service is not available")
			}
			if in.ThreadID == "" {
				return nil, apperr.New(apperr.Invalid, "thread_id is required for take_over")
			}
			return s.Threads.AssignCaptain(ctx, in.ThreadID, id)
		case "give_back":
			if s.Threads == nil || s.Store == nil {
				return nil, apperr.New(apperr.Invalid, "thread service is not available")
			}
			if in.ThreadID == "" {
				return nil, apperr.New(apperr.Invalid, "thread_id is required for give_back")
			}
			target, err := s.Store.Thread(ctx, in.ThreadID)
			if err != nil {
				return nil, err
			}
			if target.CaptainID == nil || *target.CaptainID != id {
				return nil, apperr.New(apperr.Forbidden, "this thread is not assigned to this captain")
			}
			return s.Threads.AssignCaptain(ctx, in.ThreadID, "")
		default:
			return nil, apperr.New(apperr.Invalid, "action must be list, take_over or give_back")
		}
	})

	type answerRequestIn struct {
		ThreadID  string     `json:"thread_id" jsonschema:"Crew thread ID that owns the pending request"`
		RequestID string     `json:"request_id" jsonschema:"Pending request ID to answer"`
		Answers   [][]string `json:"answers" jsonschema:"Answers to the request questions, one list per question"`
	}
	add(ts, "captain_answer_request", "Answer a pending request on a thread in this captain's crew.", func(ctx context.Context, in answerRequestIn) (any, error) {
		id, err := threadID(ctx, "")
		if err != nil {
			return nil, err
		}
		if s.Store == nil || s.Runtime == nil {
			return nil, apperr.New(apperr.Invalid, "store or runtime is not available")
		}
		capThread, err := s.Store.Thread(ctx, id)
		if err != nil {
			return nil, err
		}
		if !runtime.IsCaptain(capThread) {
			return nil, apperr.New(apperr.Forbidden, "only a captain thread can answer crew requests")
		}
		crew, err := s.Store.CrewThreads(ctx, id, false)
		if err != nil {
			return nil, err
		}
		var memberNode string
		found := false
		for _, c := range crew {
			if c.ID == in.ThreadID {
				memberNode = c.NodeID
				found = true
				break
			}
		}
		if !found {
			return nil, apperr.New(apperr.Forbidden, "target thread is not in this captain's crew")
		}
		if memberNode != s.Node.ID {
			return nil, apperr.New(apperr.Remote, "cannot answer a request on a remote crew thread")
		}
		if err := s.Runtime.Answer(ctx, in.ThreadID, in.RequestID, in.Answers); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	})

	type instructionsReadIn struct {
		ThreadID string `json:"thread_id,omitempty" jsonschema:"Captain thread ID to read (defaults to current thread)"`
	}
	add(ts, "captain_instructions_read", "Read the persistent captain instructions and crew instructions for this captain or another captain.", func(ctx context.Context, in instructionsReadIn) (any, error) {
		id, err := threadID(ctx, in.ThreadID)
		if err != nil {
			return nil, err
		}
		if s.Store == nil {
			return nil, apperr.New(apperr.Invalid, "store is not available")
		}
		target, err := s.Store.Thread(ctx, id)
		if err != nil {
			return nil, err
		}
		if !runtime.IsCaptain(target) {
			return nil, apperr.New(apperr.Invalid, "target thread is not a captain")
		}
		return map[string]any{
			"thread_id":            target.ID,
			"title":                target.Title,
			"captain_instructions": target.CaptainInstructions,
			"crew_instructions":    target.CaptainCrewInstructions,
		}, nil
	})

	type instructionsUpdateIn struct {
		CaptainInstructions *string `json:"captain_instructions,omitempty" jsonschema:"Durable instructions for this captain"`
		CrewInstructions    *string `json:"crew_instructions,omitempty" jsonschema:"Durable instructions inherited by every thread and subagent in this captain's crew"`
	}
	add(ts, "captain_instructions_update", "Update this captain's persistent instructions and/or crew instructions inherited by its team.", func(ctx context.Context, in instructionsUpdateIn) (any, error) {
		id, err := threadID(ctx, "")
		if err != nil {
			return nil, err
		}
		if s.Threads == nil {
			return nil, apperr.New(apperr.Invalid, "thread service is not available")
		}
		updated, err := s.Threads.SetCaptainInstructions(ctx, id, in.CaptainInstructions, in.CrewInstructions)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"thread_id":            updated.ID,
			"captain_instructions": updated.CaptainInstructions,
			"crew_instructions":    updated.CaptainCrewInstructions,
		}, nil
	})
}
