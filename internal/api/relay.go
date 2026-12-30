package api

import (
	"net/http"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/relay"
)

// mountRelay serves the personal relay of the mesh (ADR-069). Secrets only
// leave in the answer that creates or rotates a webhook.
func (s *Server) mountRelay(mux *http.ServeMux) {
	handle := func(pattern string, run func(http.ResponseWriter, *http.Request) (any, error)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			if s.Relay == nil {
				writeErr(w, r, apperr.New(apperr.Unavailable, "El relay no está disponible en este nodo"))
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
	handle("GET /api/relay", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return s.Relay.View(r.Context())
	})
	handle("POST /api/relay/setup", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in relay.SetupRequest
		if !decode(w, r, &in) {
			return handled, nil
		}
		return s.Relay.BeginSetup(r.Context(), in.Action, in.Node)
	})
	handle("POST /api/relay/setup/complete", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			CallbackURL string `json:"callback_url"`
		}
		if !decode(w, r, &in) {
			return handled, nil
		}
		return nil, s.Relay.CompleteSetup(r.Context(), in.CallbackURL)
	})
	handle("POST /api/relay/setup/account", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			AccountID string `json:"account_id"`
		}
		if !decode(w, r, &in) {
			return handled, nil
		}
		return nil, s.Relay.SelectAccount(r.Context(), in.AccountID)
	})
	handle("DELETE /api/relay/setup", func(http.ResponseWriter, *http.Request) (any, error) {
		s.Relay.CancelSetup()
		return nil, nil
	})
	handle("PATCH /api/relay/limits", func(w http.ResponseWriter, r *http.Request) (any, error) {
		// Decoding over the current limits allows partial changes.
		limits, err := s.Relay.Limits(r.Context())
		if err != nil {
			return nil, err
		}
		if !decode(w, r, &limits) {
			return handled, nil
		}
		return nil, s.Relay.SetLimits(r.Context(), limits)
	})
	handle("POST /api/relay/disconnect", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return nil, s.Relay.Disconnect(r.Context())
	})
	handle("POST /api/relay/connect", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return nil, s.Relay.Connect(r.Context())
	})
	handle("DELETE /api/relay/nodes/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return nil, s.Relay.Revoke(r.Context(), r.PathValue("id"))
	})
	handle("POST /api/relay/nodes/{id}/link", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return nil, s.Relay.Link(r.Context(), r.PathValue("id"))
	})
	handle("POST /api/relay/webhooks", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in relay.WebhookInput
		if !decode(w, r, &in) {
			return handled, nil
		}
		return s.Relay.CreateWebhook(r.Context(), in)
	})
	handle("PATCH /api/relay/webhooks/{id}", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			Name    *string `json:"name"`
			Enabled *bool   `json:"enabled"`
		}
		if !decode(w, r, &in) {
			return handled, nil
		}
		return nil, s.Relay.UpdateWebhook(r.Context(), r.PathValue("id"), in.Name, in.Enabled)
	})
	handle("DELETE /api/relay/webhooks/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return nil, s.Relay.DeleteWebhook(r.Context(), r.PathValue("id"))
	})
	handle("POST /api/relay/webhooks/{id}/rotate", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			RevokeNow bool `json:"revoke_now"`
		}
		if !decode(w, r, &in) {
			return handled, nil
		}
		return s.Relay.Rotate(r.Context(), r.PathValue("id"), in.RevokeNow)
	})
	handle("POST /api/relay/webhooks/{id}/test", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return s.Relay.Test(r.Context(), r.PathValue("id"))
	})
	handle("GET /api/relay/events", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return s.Relay.History(r.Context(), r.URL.Query().Get("webhook"))
	})
}

// handled marks a request already answered by decode.
var handled any = struct{ handled bool }{true}
