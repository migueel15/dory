package api

import (
	"context"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/apperr"
)

// mountSignals serves how the repositories are followed (ADR-070). The secret
// of a hand made hook only leaves in the answer of connect.
func (s *Server) mountSignals(mux *http.ServeMux) {
	handle := func(pattern string, run func(http.ResponseWriter, *http.Request) (any, error)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			if s.Signals == nil {
				writeErr(w, r, apperr.New(apperr.Unavailable, "Los eventos no están disponibles en este nodo"))
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			out, err := run(w, r)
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
	type input struct {
		Repo string `json:"repo"`
	}
	handle("GET /api/signals/repos", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		repos, err := s.Signals.Repos(r.Context())
		if err != nil {
			return nil, err
		}
		return map[string]any{"repos": repos}, nil
	})
	handle("POST /api/signals/repos/connect", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in input
		if !decode(w, r, &in) {
			return handled, nil
		}
		return s.Signals.ConnectRepo(r.Context(), in.Repo)
	})
	handle("POST /api/signals/repos/disconnect", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in input
		if !decode(w, r, &in) {
			return handled, nil
		}
		return nil, s.Signals.DisconnectRepo(r.Context(), in.Repo)
	})
	handle("POST /api/signals/refresh", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return nil, s.Signals.Refresh(r.Context())
	})
}

func (s *Server) maybeAutoHook(remoteURL string) {
	if s.Relay == nil || s.Signals == nil {
		return
	}
	slug := githubSlug(remoteURL)
	if slug == "" {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if !s.Relay.Configured(ctx) || !s.Relay.AutoHook(ctx) {
			return
		}
		if _, err := s.Signals.ConnectRepo(ctx, slug); err != nil {
			log.Printf("signals: auto hook %s: %v", slug, err)
		}
	}()
}

func githubSlug(remote string) string {
	u := strings.TrimSpace(remote)
	u = strings.TrimSuffix(u, ".git")
	for _, prefix := range []string{"https://github.com/", "http://github.com/", "git@github.com:", "ssh://git@github.com/"} {
		if rest, ok := strings.CutPrefix(u, prefix); ok {
			parts := strings.Split(strings.Trim(rest, "/"), "/")
			if len(parts) == 2 && parts[0] != "" && parts[1] != "" {
				return strings.ToLower(parts[0] + "/" + parts[1])
			}
		}
	}
	return ""
}
