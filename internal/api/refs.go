package api

import (
	"net/http"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
)

// maxRefIDs bounds each entity list of GET /api/refs, so a chat message cannot
// turn one batch lookup into an unbounded query.
const maxRefIDs = 100

// RefsThread is the compact metadata of a thread reference.
type RefsThread struct {
	ID       string  `json:"id"`
	Title    string  `json:"title"`
	Status   string  `json:"status"`
	Archived bool    `json:"archived,omitempty"`
	SideOf   *string `json:"side_of,omitempty"`
	ParentID *string `json:"parent_id,omitempty"`
}

// RefsArtifact is the compact metadata of an artifact reference.
type RefsArtifact struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Kind     string `json:"kind"`
	Archived bool   `json:"archived,omitempty"`
}

// RefsTask is the compact metadata of a task reference.
type RefsTask struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Stage    string `json:"stage"`
	Archived bool   `json:"archived,omitempty"`
}

// RefsResponse is what GET /api/refs returns for the requested ids that exist.
type RefsResponse struct {
	Threads   []RefsThread   `json:"threads"`
	Artifacts []RefsArtifact `json:"artifacts"`
	Tasks     []RefsTask     `json:"tasks"`
}

// mountRefs serves GET /api/refs, a compact lookup for inline chat references.
func (s *Server) mountRefs(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/refs", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		threadIDs, err := queryIDs(q["threads"])
		if err != nil {
			writeErr(w, r, err)
			return
		}
		artifactIDs, err := queryIDs(q["artifacts"])
		if err != nil {
			writeErr(w, r, err)
			return
		}
		taskIDs, err := queryIDs(q["tasks"])
		if err != nil {
			writeErr(w, r, err)
			return
		}
		out := RefsResponse{Threads: []RefsThread{}, Artifacts: []RefsArtifact{}, Tasks: []RefsTask{}}
		if len(threadIDs) > 0 {
			rows, err := s.Store.Threads().ListByIDs(r.Context(), threadIDs, true)
			if err != nil {
				writeErr(w, r, err)
				return
			}
			for _, t := range rows {
				out.Threads = append(out.Threads, RefsThread{
					ID: t.ID, Title: t.Title, Status: t.Status, Archived: t.ArchivedAt != nil,
					SideOf: t.SideOf, ParentID: t.ParentID,
				})
			}
		}
		if len(artifactIDs) > 0 {
			rows, err := s.Store.Artifacts().ListByIDs(r.Context(), artifactIDs, true)
			if err != nil {
				writeErr(w, r, err)
				return
			}
			for _, a := range rows {
				out.Artifacts = append(out.Artifacts, RefsArtifact{ID: a.ID, Title: a.Title, Kind: a.Kind, Archived: a.ArchivedAt != nil})
			}
		}
		if len(taskIDs) > 0 {
			rows, err := s.Store.Tasks().ListByIDs(r.Context(), taskIDs, true)
			if err != nil {
				writeErr(w, r, err)
				return
			}
			for _, t := range rows {
				out.Tasks = append(out.Tasks, RefsTask{ID: t.ID, Title: t.Title, Stage: t.Stage, Archived: t.ArchivedAt != nil})
			}
		}
		writeJSON(w, http.StatusOK, out)
	})
}

// queryIDs reads repeated or comma-separated ids, trims and dedupes them.
func queryIDs(values []string) ([]string, error) {
	seen := map[string]bool{}
	out := []string{}
	for _, raw := range values {
		for _, part := range strings.Split(raw, ",") {
			id := strings.TrimSpace(part)
			if id == "" || seen[id] {
				continue
			}
			if len(id) > 200 {
				return nil, apperr.New(apperr.Invalid, "reference id is too long")
			}
			seen[id] = true
			out = append(out, id)
			if len(out) > maxRefIDs {
				return nil, apperr.Newf(apperr.Invalid, "at most %d ids are allowed per reference type", maxRefIDs)
			}
		}
	}
	return out, nil
}
