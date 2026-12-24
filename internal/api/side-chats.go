package api

import (
	"net/http"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
)

// postSide opens a side chat of t on its owner. A repeated thread_id returns
// the same conversation and sends its first message at most once.
func (s *Server) postSide(w http.ResponseWriter, r *http.Request, t data.Thread) {
	var in app.SideChat
	if !decode(w, r, &in) {
		return
	}
	side, err := s.Threads.OpenSide(r.Context(), t.ID, in)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, side)
}
