package api

import (
	"net/http"

	"github.com/migueel15/dory/internal/apperr"
)

// mountInstructions serves the user's agent instructions and the state of
// each harness of each node.
func (s *Server) mountInstructions(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/instructions", func(w http.ResponseWriter, r *http.Request) {
		if s.Instructions == nil {
			writeErr(w, r, apperr.New(apperr.Unavailable, "this node does not manage agent instructions").With("reason", "no_instructions"))
			return
		}
		docs, err := s.Instructions.Store.Get(r.Context())
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, docs)
	})
	mux.HandleFunc("PUT /api/instructions/{doc}", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			BodyMD  string `json:"body_md"`
			Version int64  `json:"version"`
		}
		if !decode(w, r, &body) {
			return
		}
		if s.Instructions == nil {
			writeErr(w, r, apperr.New(apperr.Unavailable, "this node does not manage agent instructions").With("reason", "no_instructions"))
			return
		}
		out, err := s.Instructions.Store.Save(r.Context(), r.PathValue("doc"), body.BodyMD, body.Version)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, out)
	})
	// The state lives in the folders of one node, so these routes run there.
	mux.HandleFunc("GET /api/nodes/{node}/instructions/states", s.onNode(func(w http.ResponseWriter, r *http.Request) {
		if s.Instructions == nil {
			writeErr(w, r, apperr.New(apperr.Unavailable, "this node does not manage agent instructions").With("reason", "no_instructions"))
			return
		}
		out, err := s.Instructions.States(r.Context())
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, out)
	}))
	mux.HandleFunc("POST /api/nodes/{node}/instructions/resolve", s.onNode(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Harness string `json:"harness"`
			Action  string `json:"action"`
			Doc     string `json:"doc"`
		}
		if !decode(w, r, &body) {
			return
		}
		if s.Instructions == nil {
			writeErr(w, r, apperr.New(apperr.Unavailable, "this node does not manage agent instructions").With("reason", "no_instructions"))
			return
		}
		backup, err := s.Instructions.Resolve(r.Context(), body.Harness, body.Action, body.Doc)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"backup": backup})
	}))
}
