package api

import (
	"net/http"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/runtime"
)

// CaptainCrewRequest is a pending request belonging to a member of a captain's crew.
type CaptainCrewRequest struct {
	ThreadID    string          `json:"thread_id"`
	ThreadTitle string          `json:"thread_title"`
	Request     runtime.Request `json:"request"`
}

// CaptainOverview summarizes a captain thread's status, crew and pending crew requests.
type CaptainOverview struct {
	CaptainID               string               `json:"captain_id"`
	Status                  string               `json:"status"`
	CaptainInstructions     string               `json:"captain_instructions"`
	CaptainCrewInstructions string               `json:"captain_crew_instructions"`
	Crew                    []data.Thread        `json:"crew"`
	Requests                []CaptainCrewRequest `json:"requests"`
}

func (s *Server) getCaptainOverview(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	t, err := s.Store.ThreadIncludingArchived(r.Context(), id)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	crew, err := s.Store.CrewThreads(r.Context(), id, true)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if crew == nil {
		crew = []data.Thread{}
	}
	requests := []CaptainCrewRequest{}
	for _, member := range crew {
		if member.NodeID != s.Node.ID || member.ArchivedAt != nil {
			continue
		}
		reqs, err := s.Runtime.Requests(r.Context(), member.ID)
		if err != nil {
			continue
		}
		for _, req := range reqs {
			requests = append(requests, CaptainCrewRequest{
				ThreadID:    member.ID,
				ThreadTitle: member.Title,
				Request:     req,
			})
		}
	}
	writeJSON(w, http.StatusOK, CaptainOverview{
		CaptainID:               t.ID,
		Status:                  t.CaptainStatus,
		CaptainInstructions:     t.CaptainInstructions,
		CaptainCrewInstructions: t.CaptainCrewInstructions,
		Crew:                    crew,
		Requests:                requests,
	})
}
