package api

import (
	"net/http"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/runtime"
)

// CaptainCrewRequest is a pending request belonging to a member of a captain's crew.
type CaptainCrewRequest struct {
	ThreadID    string          `json:"thread_id"`
	ThreadTitle string          `json:"thread_title"`
	Request     runtime.Request `json:"request"`
}

// CaptainCrewError is the failure advertised by a crew member.
type CaptainCrewError struct {
	ThreadID string `json:"thread_id"`
	Text     string `json:"text"`
}

// CaptainOverview summarizes a captain thread's status, crew, pending crew
// requests, pulls and crew errors.
type CaptainOverview struct {
	CaptainID               string               `json:"captain_id"`
	Status                  string               `json:"status"`
	CaptainInstructions     string               `json:"captain_instructions"`
	CaptainCrewInstructions string               `json:"captain_crew_instructions"`
	Crew                    []data.Thread        `json:"crew"`
	Requests                []CaptainCrewRequest `json:"requests"`
	Pulls                   []app.CardPull       `json:"pulls"`
	Errors                  []CaptainCrewError   `json:"errors"`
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
		questions, err := s.Runtime.PendingQuestions(r.Context(), member.ID)
		if err != nil {
			continue
		}
		for _, question := range questions {
			requests = append(requests, CaptainCrewRequest{
				ThreadID:    member.ID,
				ThreadTitle: member.Title,
				Request:     question,
			})
		}
	}
	crewErrors := []CaptainCrewError{}
	crewIDs := make([]string, 0, len(crew))
	for _, member := range crew {
		crewIDs = append(crewIDs, member.ID)
	}
	errorsByThread, err := s.Store.ThreadErrors(r.Context(), crewIDs)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	for _, member := range crew {
		if text := errorsByThread[member.ID]; text != "" {
			crewErrors = append(crewErrors, CaptainCrewError{ThreadID: member.ID, Text: text})
		}
	}
	pulls := []app.CardPull{}
	if s.Tasks != nil {
		threadIDs := make([]string, 0, len(crew)+1)
		threadIDs = append(threadIDs, t.ID)
		for _, member := range crew {
			threadIDs = append(threadIDs, member.ID)
		}
		pulls, err = s.Tasks.ThreadPulls(r.Context(), threadIDs)
		if err != nil {
			writeErr(w, r, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, CaptainOverview{
		CaptainID:               t.ID,
		Status:                  t.CaptainStatus,
		CaptainInstructions:     t.CaptainInstructions,
		CaptainCrewInstructions: t.CaptainCrewInstructions,
		Crew:                    crew,
		Requests:                requests,
		Pulls:                   pulls,
		Errors:                  crewErrors,
	})
}
