package api

import (
	"bytes"
	"context"
	"errors"
	"image/png"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/htmlrender"
	"github.com/migueel15/dory/internal/mesh"
	"github.com/migueel15/dory/internal/mesh/peerapi"
	"github.com/migueel15/dory/internal/runtime"
)

// ThreadView is a thread with its conversation, as the chat shows it.
type ThreadView struct {
	data.Thread
	// Seq is the last event of the thread this view includes; the thread's
	// stream resumes after it.
	Seq              int                      `json:"seq"`
	LastTurnModel    *runtime.TurnModel       `json:"last_turn_model,omitempty"`
	ReportedSettings runtime.ReportedSettings `json:"reported_settings"`
	PendingSettings  *runtime.ThreadSettings  `json:"pending_settings,omitempty"`
	BlockedReason    string                   `json:"blocked_reason,omitempty"`
	BlockedDetail    string                   `json:"blocked_detail,omitempty"`
	BlockedBranch    string                   `json:"blocked_branch,omitempty"`
	PrepPhase        string                   `json:"prep_phase,omitempty"`
	PrepBranch       string                   `json:"prep_branch,omitempty"`
	Messages         []runtime.Message        `json:"messages"`
	Queue            []runtime.Queued         `json:"queue"`
	// Requests are what the agent waits for in the middle of its turn.
	Requests []runtime.Request `json:"requests"`
	Running  bool              `json:"running"`
	Worktree string            `json:"worktree"`
	// Local is false when another node owns the thread; its messages then
	// come from that node.
	Local bool `json:"local"`
}

// Remote reaches the node that owns a thread; set by the mesh.
type Remote interface {
	Forward(w http.ResponseWriter, r *http.Request, node string) bool
}

func (s *Server) mountThreads(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/threads/{id}/captures/{request}", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 12<<20))
		if err != nil {
			w.WriteHeader(http.StatusRequestEntityTooLarge)
			return
		}
		if len(data) > 0 {
			cfg, err := png.DecodeConfig(bytes.NewReader(data))
			if err != nil || cfg.Width > 10000 || cfg.Height > 10000 {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
		}
		if !s.Runtime.DeliverCapture(t.ID, r.PathValue("request"), r.Header.Get("X-Dory-Client"), data) {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))

	mux.HandleFunc("GET /api/threads/{id}/services", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		writeJSON(w, http.StatusOK, s.Runtime.ThreadServices(t.ID))
	}))
	mux.HandleFunc("POST /api/threads/{id}/processes/{pid}/stop", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		pid, err := strconv.Atoi(r.PathValue("pid"))
		if err != nil || pid < 2 {
			writeErr(w, r, apperr.New(apperr.Invalid, "invalid PID").With("reason", "pid_invalid"))
			return
		}
		if err := s.Runtime.StopService(t.ID, pid); err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	mux.HandleFunc("POST /api/thread-groups", func(w http.ResponseWriter, r *http.Request) {
		var in app.GroupMenuAction
		if !decode(w, r, &in) {
			return
		}
		groups, err := s.Threads.ApplyGroupMenu(r.Context(), s.Store, in)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, groups)
	})
	mux.HandleFunc("GET /api/threads", func(w http.ResponseWriter, r *http.Request) {
		f, err := parseFilter(r)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		if f.Limit == 0 {
			f.Limit = 1000
		}
		threads, err := s.Store.Threads().List(r.Context(), f)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		// Side chats are reached from their host, never from the general lists.
		if f.Fields["id"] == nil && f.Fields["side_of"] == nil {
			threads = slices.DeleteFunc(threads, func(t data.Thread) bool { return t.SideOf != nil })
		}
		writeJSON(w, http.StatusOK, threads)
	})
	mux.HandleFunc("POST /api/threads", s.postThread)
	// A thread runs where it is created: the mesh forwards it to the chosen node.
	mux.HandleFunc("POST /api/nodes/{node}/threads", s.postThread)
	// The mode of a thread is fixed at creation: an update may repeat it but
	// never change it.
	mux.HandleFunc("PATCH /api/threads/{id}", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		var body struct {
			Mode *string `json:"mode,omitempty"`
		}
		if !decode(w, r, &body) {
			return
		}
		if body.Mode != nil {
			if _, err := s.Threads.SetMode(r.Context(), t.ID, *body.Mode); err != nil {
				writeErr(w, r, err)
				return
			}
		}
		writeJSON(w, http.StatusOK, t)
	}))
	mux.HandleFunc("POST /api/threads/{id}/sides", s.owned(s.postSide))
	mux.HandleFunc("GET /api/threads/{id}/captain", s.getCaptainOverview)
	mux.HandleFunc("GET /api/threads/{id}/stream", s.owned(s.streamThread))
	mux.HandleFunc("POST /api/threads/{id}/migrate", s.owned(s.postMigrateThread))
	mux.HandleFunc("POST /api/threads/{id}/import", s.postImportThread)
	mux.HandleFunc("GET /api/threads/{id}", s.ownedArchived(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		// Read before the messages: whatever is recorded in between is replayed.
		seq := s.Runtime.EventSeq(r.Context(), t.ID)
		msgs, err := s.Runtime.Messages(r.Context(), t.ID)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		if r.URL.Query().Get("view") == "light" {
			msgs = lightMessages(msgs)
		}
		requests, err := s.Runtime.Requests(r.Context(), t.ID)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		dir, _ := s.Runtime.Dir(r.Context(), t.ID)
		blockedDetail, blockedBranch := s.Runtime.BlockedDetail(t.ID)
		prepPhase, prepBranch := s.Runtime.PrepPhase(t.ID)
		writeJSON(w, http.StatusOK, ThreadView{Thread: t, Seq: seq, LastTurnModel: s.Runtime.LastTurnModel(r.Context(), t.ID), ReportedSettings: s.Runtime.ReportedSettings(r.Context(), t), PendingSettings: s.Runtime.Pending(t.ID), BlockedReason: s.Runtime.BlockedReason(t.ID), BlockedDetail: blockedDetail, BlockedBranch: blockedBranch, PrepPhase: prepPhase, PrepBranch: prepBranch, Messages: msgs, Queue: s.Runtime.Queue(t.ID), Requests: requests, Running: s.Runtime.Running(t.ID), Worktree: dir, Local: true})
	}))
	mux.HandleFunc("GET /api/threads/{id}/messages", s.ownedArchived(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		ids := r.URL.Query()["id"]
		if len(ids) == 0 {
			writeErr(w, r, apperr.New(apperr.Invalid, "at least one id is required"))
			return
		}
		if len(ids) > 200 {
			writeErr(w, r, apperr.New(apperr.Invalid, "at most 200 ids are allowed"))
			return
		}
		msgs, err := s.Runtime.MessagesByID(r.Context(), t.ID, ids)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, msgs)
	}))
	mux.HandleFunc("POST /api/threads/{id}/messages", func(w http.ResponseWriter, r *http.Request) {
		if t, err := s.Store.ThreadIncludingArchived(r.Context(), r.PathValue("id")); err == nil && t.ArchivedAt != nil {
			writeErr(w, r, apperr.New(apperr.Invalid, "the thread is archived; restore it before sending"))
			return
		}
		s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
			var body struct {
				peerapi.SendMessageRequest
				ImplementPlan *struct {
					TaskID   string                 `json:"task_id"`
					Settings runtime.ThreadSettings `json:"settings"`
				} `json:"implement_plan,omitempty"`
			}
			if !decode(w, r, &body) {
				return
			}
			if plan := body.ImplementPlan; plan != nil {
				ctx := r.Context()
				if t.TaskID == nil || *t.TaskID != plan.TaskID || t.Mode == "chat" || t.Status == "waiting" || t.Status == "working" || s.Runtime.Running(t.ID) || s.Runtime.BlockedReason(t.ID) != "" {
					writeErr(w, r, apperr.New(apperr.Conflict, "thread unavailable for this task"))
					return
				}
				task, err := s.Tasks.ImplementationTask(ctx, plan.TaskID, true)
				if err != nil {
					writeErr(w, r, err)
					return
				}
				task.Branch = t.Branch
				body.Kind = "" // The runtime commits the kind and model together after startup.
				body.Text = s.Tasks.Prompt(ctx, task)
			}
			if body.SenderThreadID == "" && !runtime.IsCaptain(t) {
				trimmed := strings.TrimSpace(body.Text)
				if trimmed == "/captain" {
					if _, err := s.Threads.SetCaptain(r.Context(), t.ID, true); err != nil {
						writeErr(w, r, err)
						return
					}
					w.WriteHeader(http.StatusNoContent)
					return
				}
				if strings.HasPrefix(body.Text, "/captain ") {
					if _, err := s.Threads.SetCaptain(r.Context(), t.ID, true); err != nil {
						writeErr(w, r, err)
						return
					}
					body.Text = strings.TrimPrefix(body.Text, "/captain ")
				}
			}
			if body.Text == "" && len(body.Files) == 0 {
				writeErr(w, r, apperr.New(apperr.Invalid, "text is required"))
				return
			}
			var files []runtime.Attachment
			for _, id := range body.Files {
				a, err := s.Runtime.Attachment(t.ID, id)
				if err != nil {
					writeErr(w, r, err)
					return
				}
				files = append(files, a)
			}
			if (body.Kind == "plan" || body.Kind == "implement") && body.Kind != t.Kind {
				if _, err := s.Store.Threads().Patch(r.Context(), t.ID, data.Fields{"kind": body.Kind}); err != nil {
					writeErr(w, r, err)
					return
				}
			}
			if body.SenderThreadID == "" {
				r = r.WithContext(runtime.WithOrigin(r.Context(), body.CaptureClient))
			}
			r = r.WithContext(runtime.WithMessageID(r.Context(), body.MessageID))
			if s.Threads != nil {
				if err := s.Threads.AwaitPreparation(r.Context(), t.ID); err != nil {
					writeErr(w, r, err)
					return
				}
			}
			if t.SideOf != nil && body.SenderThreadID == "" && t.Title == runtime.DefaultSideTitle && body.Text != "" {
				if _, err := s.Store.Threads().Patch(r.Context(), t.ID, data.Fields{"title": app.ShortTitle(body.Text)}); err != nil {
					writeErr(w, r, err)
					return
				}
			}
			send := func() error { return s.Runtime.SendFrom(r.Context(), t.ID, body.SenderThreadID, body.Text, files...) }
			if plan := body.ImplementPlan; plan != nil {
				send = func() error { return s.Runtime.ImplementPlan(r.Context(), t.ID, plan.TaskID, body.Text, plan.Settings) }
			} else if body.Steer && body.SenderThreadID == "" {
				send = func() error { return s.Runtime.SendSteer(r.Context(), t.ID, body.Text, files...) }
			}
			if err := send(); err != nil {
				writeErr(w, r, err)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		})(w, r)
	})
	// Pushes a snippet or text into the thread's composer on open clients
	// without sending it yet (e.g. from Neovim or the side-panel terminal).
	mux.HandleFunc("POST /api/threads/{id}/composer", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		var body struct {
			Text    string `json:"text,omitempty"`
			File    string `json:"file,omitempty"`
			Start   int    `json:"start,omitempty"`
			End     int    `json:"end,omitempty"`
			Snippet string `json:"snippet,omitempty"`
			Reply   string `json:"reply,omitempty"`
		}
		if !decode(w, r, &body) {
			return
		}
		if body.Text == "" && body.Snippet == "" && body.File == "" {
			writeErr(w, r, apperr.New(apperr.Invalid, "text, snippet or file is required"))
			return
		}
		if s.Events != nil {
			s.Events.Notify(Change{Entity: "composer", ID: t.ID, Data: body})
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	// A subagent's node reports how its turn ended; the parent's node records
	// it and wakes the parent.
	mux.HandleFunc("POST /api/threads/{id}/delegations/complete", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		var o runtime.Outcome
		if !decode(w, r, &o) {
			return
		}
		o.ParentThreadID = t.ID
		if err := s.Runtime.Complete(r.Context(), o); err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	mux.HandleFunc("GET /api/threads/{id}/delegations", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		out, err := s.Runtime.Delegations(r.Context(), t.ID)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, out)
	}))
	// Going back to a user message: files, conversation and session.
	mux.HandleFunc("POST /api/threads/{id}/revert", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		var body struct {
			MessageID string `json:"message_id"`
		}
		if !decode(w, r, &body) {
			return
		}
		out, err := s.Runtime.Revert(r.Context(), t.ID, body.MessageID)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, out)
	}))
	mux.HandleFunc("POST /api/threads/{id}/interrupt", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		if s.Threads != nil {
			s.Threads.InterruptPreparation(t.ID)
		}
		if err := s.Runtime.Interrupt(r.Context(), t.ID); err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	// Answers to a request the agent waits for, one list per question.
	mux.HandleFunc("POST /api/threads/{id}/requests/{req}", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		var body struct {
			Answers [][]string `json:"answers"`
			// Files lists, per question, the attachments sent with its answer.
			Files  [][]string `json:"files"`
			Cancel bool       `json:"cancel"`
		}
		if !decode(w, r, &body) {
			return
		}
		if body.Cancel {
			if err := s.Runtime.CancelQuestion(r.Context(), t.ID, r.PathValue("req"), body.Answers); err != nil {
				writeErr(w, r, err)
				return
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		for i, ids := range body.Files {
			if i >= len(body.Answers) || len(ids) == 0 {
				continue
			}
			var files []runtime.Attachment
			for _, id := range ids {
				a, err := s.Runtime.Attachment(t.ID, id)
				if err != nil {
					writeErr(w, r, err)
					return
				}
				files = append(files, a)
			}
			// The paths go with the free answer, as in a message.
			a := body.Answers[i]
			if len(a) == 0 {
				a = []string{""}
			}
			a[len(a)-1] = runtime.WithAttachments(a[len(a)-1], files)
			body.Answers[i] = a
		}
		err := s.Runtime.Answer(r.Context(), t.ID, r.PathValue("req"), body.Answers)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	// The values of a secret request, or its decline. The body is never logged.
	mux.HandleFunc("POST /api/threads/{id}/secrets/{req}", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		var body struct {
			Values  map[string]string `json:"values"`
			Decline bool              `json:"decline"`
		}
		if !decode(w, r, &body) {
			return
		}
		err := s.Runtime.AnswerSecret(r.Context(), t.ID, r.PathValue("req"), body.Values, body.Decline)
		clear(body.Values)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	mux.HandleFunc("POST /api/threads/{id}/attachments", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		f, h, err := r.FormFile("file")
		if err != nil {
			writeErr(w, r, apperr.New(apperr.Invalid, "file is required"))
			return
		}
		defer f.Close()
		a, err := s.Runtime.SaveAttachment(t.ID, h.Filename, h.Header.Get("Content-Type"), f)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, a)
	}))
	mux.HandleFunc("GET /api/threads/{id}/attachments/{file}", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		path, err := s.Runtime.AttachmentPath(t.ID, r.PathValue("file"))
		if err != nil {
			writeErr(w, r, err)
			return
		}
		w.Header().Set("Cache-Control", "private, max-age=86400")
		http.ServeFile(w, r, path)
	}))
	// A page of render_html, wrapped in the theme. The CSP sandbox gives it an
	// opaque origin even when opened outside its iframe.
	mux.HandleFunc("GET /api/threads/{id}/renders/{file}", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		path, err := s.Runtime.AttachmentPath(t.ID, r.PathValue("file"))
		if err != nil {
			writeErr(w, r, err)
			return
		}
		page, err := os.ReadFile(path)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "sandbox allow-scripts allow-popups")
		w.Header().Set("Cache-Control", "private, max-age=86400")
		w.Write([]byte(htmlrender.Document(string(page), r.URL.Query().Get("theme") != "light")))
	}))
	// Messages waiting for the running turn: edit, drop or send now.
	mux.HandleFunc("POST /api/threads/{id}/queue/{run}", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		var body struct {
			Action string    `json:"action"`
			Text   string    `json:"text"`
			Files  *[]string `json:"files"`
		}
		if !decode(w, r, &body) {
			return
		}
		run := r.PathValue("run")
		var err error
		switch body.Action {
		case "edit":
			if body.Files != nil {
				files := make([]runtime.Attachment, 0, len(*body.Files))
				for _, id := range *body.Files {
					a, aerr := s.Runtime.Attachment(t.ID, id)
					if aerr != nil {
						writeErr(w, r, aerr)
						return
					}
					files = append(files, a)
				}
				err = s.Runtime.EditQueuedWithFiles(r.Context(), t.ID, run, body.Text, files)
			} else {
				err = s.Runtime.EditQueued(r.Context(), t.ID, run, body.Text)
			}
		case "pause":
			err = s.Runtime.PauseQueued(r.Context(), t.ID, run, true)
		case "resume":
			err = s.Runtime.PauseQueued(r.Context(), t.ID, run, false)
		case "cancel":
			err = s.Runtime.CancelQueued(r.Context(), t.ID, run)
		case "steer":
			err = s.Runtime.SteerQueued(r.Context(), t.ID, run)
		default:
			writeErr(w, r, apperr.New(apperr.Invalid, "action must be edit, cancel, steer, pause or resume"))
			return
		}
		if err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	// Model, effort and permissions apply from the next turn.
	mux.HandleFunc("POST /api/threads/{id}/settings", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		var body runtime.ThreadSettings
		if !decode(w, r, &body) {
			return
		}
		out, err := s.Runtime.Configure(r.Context(), t.ID, body)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, out)
	}))
	// Unfreeze a thread blocked by a usage limit or sync failure, optionally
	// switching model or skipping origin sync once.
	mux.HandleFunc("POST /api/threads/{id}/resume", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		var body struct {
			runtime.ThreadSettings
			SkipSync bool `json:"skip_sync"`
		}
		if r.Body != nil && r.ContentLength != 0 {
			if !decode(w, r, &body) {
				return
			}
		}
		out, err := s.Runtime.ResumeWithOptions(r.Context(), t.ID, runtime.ResumeOptions{
			Settings: &body.ThreadSettings,
			SkipSync: body.SkipSync,
		})
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, out)
	}))
	// Slash commands and skills of the thread's harness, for / and $ in the composer.
	mux.HandleFunc("GET /api/threads/{id}/commands", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		dir, err := s.Runtime.Dir(r.Context(), t.ID)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		home, _ := os.UserHomeDir()
		commands, skills := s.Runtime.Commands(s.Runtime.Paths(home), dir, t.Provider)
		writeJSON(w, http.StatusOK, map[string]any{"commands": commands, "skills": skills})
	}))
	// Files of the thread's folder, for @ mentions in the composer.
	mux.HandleFunc("GET /api/threads/{id}/files", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		dir, err := s.Runtime.Dir(r.Context(), t.ID)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, runtime.Files(r.Context(), dir, r.URL.Query().Get("q"), 30))
	}))
	mux.HandleFunc("GET /api/threads/{id}/diff", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		d, err := s.Runtime.DiffAgainst(r.Context(), t.ID, r.URL.Query().Get("base"))
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"diff": d.Diff, "branch": t.Branch, "base": d.Base, "branches": d.Branches})
	}))
	// Organisation of a thread replicates, so any node can change it.
	mux.HandleFunc("POST /api/threads/{id}/actions", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Action            string   `json:"action"`
			Title             string   `json:"title"`
			Until             string   `json:"until"`
			TaskID            string   `json:"task_id"`
			ProjectID         string   `json:"project_id"`
			KeepWorktree      bool     `json:"keep_worktree"`
			AllowInterrupt    bool     `json:"allow_interrupt"`
			ExpectedActiveIDs []string `json:"expected_active_ids"`
			Captain                 *bool    `json:"captain,omitempty"`
			CaptainID               *string  `json:"captain_id,omitempty"`
			CaptainInstructions     *string  `json:"captain_instructions,omitempty"`
			CaptainCrewInstructions *string  `json:"captain_crew_instructions,omitempty"`
		}
		if !decode(w, r, &body) {
			return
		}
		id := r.PathValue("id")
		if body.Action == "set_captain" {
			if body.Captain == nil {
				writeErr(w, r, apperr.New(apperr.Invalid, "captain is required"))
				return
			}
			t, err := s.Threads.SetCaptain(r.Context(), id, *body.Captain)
			if err != nil {
				writeErr(w, r, err)
				return
			}
			writeJSON(w, http.StatusOK, t)
			return
		}
		if body.Action == "set_captain_instructions" {
			t, err := s.Threads.SetCaptainInstructions(r.Context(), id, body.CaptainInstructions, body.CaptainCrewInstructions)
			if err != nil {
				writeErr(w, r, err)
				return
			}
			writeJSON(w, http.StatusOK, t)
			return
		}
		if body.Action == "assign_captain" {
			captainID := ""
			if body.CaptainID != nil {
				captainID = *body.CaptainID
			}
			t, err := s.Threads.AssignCaptain(r.Context(), id, captainID)
			if err != nil {
				writeErr(w, r, err)
				return
			}
			writeJSON(w, http.StatusOK, t)
			return
		}
		// A peer only ever asks for one thread, as when another node archives a
		// child it already resolved; a person archives the whole group.
		group := !strings.HasPrefix(auth.Actor(r.Context()), "peer:")
		if group && (body.Action == "archive" || body.Action == "archive_subagents") {
			t, res, err := s.archiveGroup(r.Context(), id, body.Action == "archive_subagents", body.KeepWorktree, body.AllowInterrupt, body.ExpectedActiveIDs)
			if err != nil {
				writeErr(w, r, err)
				return
			}
			writeJSON(w, http.StatusOK, ThreadArchive{Thread: t, Archive: res})
			return
		}
		if body.Action == "move_project" {
			t, err := s.Threads.MoveProject(r.Context(), id, body.ProjectID)
			if err != nil {
				writeErr(w, r, err)
				return
			}
			writeJSON(w, http.StatusOK, t)
			return
		}
		if body.Action == "continue_project" {
			t, err := s.Threads.ContinueInProject(r.Context(), id, body.ProjectID)
			if err != nil {
				writeErr(w, r, err)
				return
			}
			writeJSON(w, http.StatusOK, t)
			return
		}
		t, err := s.ThreadAction(r.Context(), id, body.Action, body.Title, body.Until, body.TaskID, app.ArchiveOptions{KeepWorktree: body.KeepWorktree})
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, t)
	})
}

// A peer asking us for a thread it still owns has a different view of
// ownership. Sending the request straight back would loop until timeout.
func (s *Server) forwardThread(w http.ResponseWriter, r *http.Request, node string) {
	if auth.Actor(r.Context()) == "peer:"+node {
		writeErr(w, r, apperr.New(apperr.Conflict, "los nodos aún no coinciden en la ubicación del hilo"))
		return
	}
	if s.Remote != nil && s.Remote.Forward(w, r, node) {
		return
	}
	writeErr(w, r, apperr.New(apperr.NodeOffline, "the node that runs this thread is not connected").With("thread", true))
}

type remoteThreadEntry struct {
	node      string
	createdAt time.Time
}

const remoteThreadCacheTTL = 5 * time.Minute

func (s *Server) rememberRemoteThread(id, node string) {
	if id == "" || node == "" || node == s.Node.ID {
		return
	}
	s.remoteThreads.Store(id, remoteThreadEntry{node: node, createdAt: time.Now()})
}

func (s *Server) remoteThreadNode(id string) (string, bool) {
	raw, ok := s.remoteThreads.Load(id)
	if !ok {
		return "", false
	}
	entry := raw.(remoteThreadEntry)
	if time.Since(entry.createdAt) > remoteThreadCacheTTL {
		s.remoteThreads.Delete(id)
		return "", false
	}
	return entry.node, true
}

// owned runs h on the node that owns the thread: here, or forwarded to its
// node through the mesh.
func (s *Server) owned(h func(http.ResponseWriter, *http.Request, data.Thread)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		t, err := s.Store.Threads().Get(r.Context(), id)
		if err != nil {
			if errors.Is(err, data.ErrNotFound) {
				if node, ok := s.remoteThreadNode(id); ok {
					s.forwardThread(w, r, node)
					return
				}
			}
			writeErr(w, r, err)
			return
		}
		if t.NodeID != s.Node.ID {
			s.forwardThread(w, r, t.NodeID)
			return
		}
		h(w, r, t)
	}
}

func (s *Server) postThread(w http.ResponseWriter, r *http.Request) {
	var body peerapi.CreateThreadRequest
	if !decode(w, r, &body) {
		return
	}
	t, err := s.Threads.Create(runtime.WithOrigin(r.Context(), body.CaptureClient), app.CreateThread{Node: r.PathValue("node"), CreateThreadRequest: body})
	if t.ID != "" && t.NodeID != "" && t.NodeID != s.Node.ID {
		s.rememberRemoteThread(t.ID, t.NodeID)
	}
	if err != nil {
		writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, peerapi.CreateThreadResponse{ThreadID: t.ID, Thread: &t})
}

// ThreadArchive is the thread as every action returns it, plus what the group
// archival did or what the caller must confirm first. Keeping the thread fields
// at the top level leaves the existing clients working.
type ThreadArchive struct {
	data.Thread
	Archive app.ArchiveGroupResult `json:"archive"`
}

// archiveGroup archives a thread with its subagents, or only its subagents,
// and returns the thread as the store sees it afterwards.
func (s *Server) archiveGroup(ctx context.Context, id string, subagentsOnly, keepWorktree, allowInterrupt bool, expected []string) (data.Thread, app.ArchiveGroupResult, error) {
	req := app.ArchiveGroupRequest{
		ThreadID:          id,
		Scope:             app.ArchiveScopeThread,
		KeepWorktree:      keepWorktree,
		AllowInterrupt:    allowInterrupt,
		ExpectedActiveIDs: expected,
	}
	if subagentsOnly {
		// Subagents keep their worktree: their branches are reviewed later.
		req.Scope, req.KeepWorktree = app.ArchiveScopeSubagents, true
	}
	res, err := s.Threads.ArchiveGroup(ctx, req)
	if err != nil {
		return data.Thread{}, res, err
	}
	t, err := s.Store.ThreadIncludingArchived(ctx, id)
	if err != nil {
		return data.Thread{}, res, err
	}
	return t, res, nil
}

func (s *Server) ThreadAction(ctx context.Context, id, action, title, until, taskID string, archive app.ArchiveOptions) (data.Thread, error) {
	if action == "delete" {
		t, err := s.Store.ThreadIncludingArchived(ctx, id)
		if err != nil {
			return data.Thread{}, err
		}
		return t, s.Threads.Delete(ctx, id, archive.KeepWorktree)
	}
	if action == "unarchive" {
		t, err := s.Store.ThreadIncludingArchived(ctx, id)
		if err != nil {
			return data.Thread{}, err
		}
		if t.ArchivedAt == nil {
			return t, nil
		}
		if t.NodeID != s.Node.ID {
			if s.PeerClient == nil {
				return data.Thread{}, apperr.New(apperr.NodeOffline, "the node that runs this thread is not connected").With("thread", true)
			}
			var out data.Thread
			err := s.PeerClient.Call(ctx, t.NodeID, http.MethodPost, "/api/threads/"+url.PathEscape(id)+"/actions",
				map[string]string{"action": action}, &out)
			return out, err
		}
		return s.Threads.Unarchive(ctx, id)
	}
	t, err := s.Store.Threads().Get(ctx, id)
	if err != nil {
		return t, err
	}
	if action == "read" {
		// The remote view may already show activity that has not reached this cache.
		if t.NodeID != s.Node.ID && !t.StateStale && !strings.HasPrefix(auth.Actor(ctx), "peer:") && s.PeerClient != nil {
			err := s.PeerClient.Call(ctx, t.NodeID, http.MethodPost, "/api/threads/"+url.PathEscape(id)+"/actions",
				map[string]string{"action": action}, &t)
			if !errors.Is(err, mesh.ErrUnreachable) {
				return t, err
			}
		}
		return s.Store.MarkThreadRead(ctx, id)
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	fields := make(map[string]any)
	switch action {
	case "rename":
		if title == "" {
			return t, data.ErrInvalid.Msgf("title is required")
		}
		fields["title"] = title
	case "pin":
		fields["pinned_at"] = now
	case "unpin":
		fields["pinned_at"] = nil
	case "unread":
		fields["read_at"] = nil
	case "settle":
		fields["settled_at"] = now
	case "unsettle":
		fields["settled_at"] = nil
	case "snooze":
		if _, err := time.Parse(time.RFC3339, until); err != nil {
			return t, data.ErrInvalid.Msgf("until must be an RFC 3339 time")
		}
		fields["snoozed_until"] = until
	case "unsnooze":
		fields["snoozed_until"] = nil
	case "link":
		if taskID != "" {
			if _, err := s.Tasks.Adopt(ctx, taskID); err != nil {
				return t, err
			}
		}
		if taskID == "" {
			fields["task_id"] = nil
			fields["task_linked_at"] = nil
		} else {
			fields["task_id"] = taskID
			fields["task_linked_at"] = now
		}
	case "archive":
		return t, s.Threads.Archive(ctx, t.ID, archive)
	default:
		return t, data.ErrInvalid.Msgf("unknown action %s", action)
	}
	return s.Store.Threads().Patch(ctx, id, fields)
}
