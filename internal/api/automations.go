package api

import (
	"net/http"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/automation"
)

// AutomationPeerHandler serves the runs this node holds to paired nodes.
func (s *Server) AutomationPeerHandler() http.Handler {
	if s.Automations == nil {
		return nil
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /peer/v2/automations/{id}/runs", func(w http.ResponseWriter, r *http.Request) {
		runs, err := s.Automations.LocalRuns(r.Context(), r.PathValue("id"))
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"runs": runs})
	})
	return mux
}

func (s *Server) mountAutomations(mux *http.ServeMux) {
	handle := func(pattern string, run func(http.ResponseWriter, *http.Request, automation.Actor) (any, error)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			if s.Automations == nil {
				writeErr(w, r, apperr.New(apperr.Unavailable, "Las automatizaciones no están disponibles en este nodo"))
				return
			}
			var actor automation.Actor
			if thread := auth.AgentThread(r.Context()); thread != "" {
				var err error
				actor, err = s.Automations.Agent(r.Context(), thread)
				if err == nil {
					err = actor.RequireFullAccess()
				}
				if err != nil {
					writeErr(w, r, err)
					return
				}
			}
			out, err := run(w, r, actor)
			switch {
			case err != nil:
				writeErr(w, r, err)
			case out == handled:
			case out == nil:
				w.WriteHeader(http.StatusNoContent)
			default:
				writeJSON(w, http.StatusOK, out)
			}
		})
	}
	view := func(r *http.Request, a automation.Automation, err error) (any, error) {
		if err != nil {
			return nil, err
		}
		return s.Automations.View(r.Context(), a), nil
	}
	handle("GET /api/automations/options", func(_ http.ResponseWriter, r *http.Request, actor automation.Actor) (any, error) {
		q := r.URL.Query()
		return s.Automations.FormOptions(r.Context(), actor, automation.FormQuery{
			NodeID: q.Get("node_id"), IncludeThreads: q.Get("include_threads") == "true",
		})
	})
	handle("GET /api/automations", func(_ http.ResponseWriter, r *http.Request, actor automation.Actor) (any, error) {
		// With a thread token, ?thread authenticates the caller. It must
		// never implicitly restrict the list to its own subscriptions.
		filter := r.URL.Query().Get("thread")
		if actor.Agent {
			filter = r.URL.Query().Get("thread_id")
		}
		items, err := s.Automations.List(r.Context(), actor, filter)
		return map[string]any{"automations": items}, err
	})
	handle("POST /api/automations", func(w http.ResponseWriter, r *http.Request, actor automation.Actor) (any, error) {
		var in automation.Input
		if !decode(w, r, &in) {
			return handled, nil
		}
		a, err := s.Automations.Create(r.Context(), actor, in)
		return view(r, a, err)
	})
	handle("PUT /api/automations/{id}", func(w http.ResponseWriter, r *http.Request, actor automation.Actor) (any, error) {
		var in automation.Input
		if !decode(w, r, &in) {
			return handled, nil
		}
		a, err := s.Automations.Update(r.Context(), actor, r.PathValue("id"), in)
		return view(r, a, err)
	})
	handle("DELETE /api/automations/{id}", func(_ http.ResponseWriter, r *http.Request, actor automation.Actor) (any, error) {
		return nil, s.Automations.Delete(r.Context(), actor, r.PathValue("id"))
	})
	handle("POST /api/automations/{id}/pause", func(_ http.ResponseWriter, r *http.Request, actor automation.Actor) (any, error) {
		a, err := s.Automations.Pause(r.Context(), actor, r.PathValue("id"))
		return view(r, a, err)
	})
	handle("POST /api/automations/{id}/resume", func(_ http.ResponseWriter, r *http.Request, actor automation.Actor) (any, error) {
		a, err := s.Automations.Resume(r.Context(), actor, r.PathValue("id"))
		return view(r, a, err)
	})
	handle("POST /api/automations/{id}/test", func(_ http.ResponseWriter, r *http.Request, actor automation.Actor) (any, error) {
		return nil, s.Automations.Test(r.Context(), actor, r.PathValue("id"))
	})
	handle("GET /api/automations/{id}/runs", func(_ http.ResponseWriter, r *http.Request, actor automation.Actor) (any, error) {
		runs, err := s.Automations.Runs(r.Context(), actor, r.PathValue("id"))
		if runs == nil {
			runs = []automation.Run{}
		}
		return map[string]any{"runs": runs}, err
	})
	handle("POST /api/automations/{id}/runs/{run}/cancel", func(_ http.ResponseWriter, r *http.Request, actor automation.Actor) (any, error) {
		return nil, s.Automations.CancelRun(r.Context(), actor, r.PathValue("id"), r.PathValue("run"))
	})
}
