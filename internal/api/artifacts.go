package api

import (
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
)

// maxArtifactRequest leaves room for the JSON escaping of the largest body.
const maxArtifactRequest = 4 * app.MaxArtifactBody

func decodeArtifact(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxArtifactRequest)).Decode(v); err != nil {
		writeErr(w, r, apperr.Wrap(apperr.Invalid, err, "invalid JSON body"))
		return false
	}
	return true
}

func reply[T any](w http.ResponseWriter, r *http.Request, status int, v T, err error) {
	if err != nil {
		writeErr(w, r, err)
		return
	}
	writeJSON(w, status, v)
}

func (s *Server) mountArtifacts(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/artifacts", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		list, err := s.Artifacts.List(r.Context(), app.ArtifactFilter{
			ProjectID: q.Get("project_id"), Scope: q.Get("scope"), ThreadID: q.Get("thread_id"),
			Kind: q.Get("kind"), Query: q.Get("q"), Archived: q.Get("archived") == "true",
		})
		reply(w, r, http.StatusOK, list, err)
	})
	mux.HandleFunc("POST /api/artifacts", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Kind      string  `json:"kind"`
			Title     string  `json:"title"`
			Body      string  `json:"body"`
			ProjectID *string `json:"project_id"`
			ThreadID  string  `json:"thread_id"`
		}
		if !decodeArtifact(w, r, &body) {
			return
		}
		a, err := s.Artifacts.Create(r.Context(), app.NewArtifact{Kind: body.Kind, Title: body.Title, Body: body.Body,
			ProjectID: body.ProjectID, ThreadID: body.ThreadID, Author: "user"})
		reply(w, r, http.StatusCreated, a, err)
	})
	mux.HandleFunc("GET /api/artifacts/{id}", func(w http.ResponseWriter, r *http.Request) {
		a, err := s.Artifacts.Get(r.Context(), r.PathValue("id"))
		reply(w, r, http.StatusOK, a, err)
	})
	mux.HandleFunc("PATCH /api/artifacts/{id}", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Title string `json:"title"`
		}
		if !decode(w, r, &body) {
			return
		}
		a, err := s.Artifacts.Rename(r.Context(), r.PathValue("id"), body.Title)
		reply(w, r, http.StatusOK, a, err)
	})
	mux.HandleFunc("PUT /api/artifacts/{id}/body", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Body     string `json:"body"`
			Revision int64  `json:"revision"`
		}
		if !decodeArtifact(w, r, &body) {
			return
		}
		a, err := s.Artifacts.Write(r.Context(), r.PathValue("id"), body.Body, body.Revision, "user")
		reply(w, r, http.StatusOK, a, err)
	})
	mux.HandleFunc("DELETE /api/artifacts/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := s.Artifacts.Archive(r.Context(), r.PathValue("id")); err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /api/artifacts/{id}/restore", func(w http.ResponseWriter, r *http.Request) {
		a, err := s.Artifacts.Restore(r.Context(), r.PathValue("id"))
		reply(w, r, http.StatusOK, a, err)
	})
	mux.HandleFunc("GET /api/artifacts/{id}/threads", func(w http.ResponseWriter, r *http.Request) {
		threads, err := s.Artifacts.Threads(r.Context(), r.PathValue("id"))
		reply[[]data.Thread](w, r, http.StatusOK, threads, err)
	})
	mux.HandleFunc("GET /api/artifacts/{id}/versions", func(w http.ResponseWriter, r *http.Request) {
		versions, err := s.Artifacts.ListVersions(r.Context(), r.PathValue("id"))
		reply(w, r, http.StatusOK, versions, err)
	})
	mux.HandleFunc("GET /api/artifacts/{id}/versions/diff", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		fromRev, toRev := int64(-1), int64(0)
		if v := q.Get("from"); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n < 0 {
				writeErr(w, r, apperr.New(apperr.Invalid, "invalid from revision"))
				return
			}
			fromRev = n
		}
		if v := q.Get("to"); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n <= 0 {
				writeErr(w, r, apperr.New(apperr.Invalid, "invalid to revision"))
				return
			}
			toRev = n
		}
		diff, err := s.Artifacts.DiffVersions(r.Context(), r.PathValue("id"), fromRev, toRev)
		reply(w, r, http.StatusOK, diff, err)
	})
	// Links are replicated rows, so any node serves them for any thread.
	mux.HandleFunc("GET /api/threads/{id}/artifacts", func(w http.ResponseWriter, r *http.Request) {
		list, err := s.Artifacts.OfThread(r.Context(), r.PathValue("id"))
		reply(w, r, http.StatusOK, list, err)
	})
	mux.HandleFunc("POST /api/threads/{id}/artifacts", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			ArtifactID string `json:"artifact_id"`
		}
		if !decode(w, r, &body) {
			return
		}
		link, err := s.Artifacts.Link(r.Context(), body.ArtifactID, r.PathValue("id"))
		reply(w, r, http.StatusOK, link, err)
	})
	mux.HandleFunc("DELETE /api/threads/{id}/artifacts/{artifact}", func(w http.ResponseWriter, r *http.Request) {
		if err := s.Artifacts.Unlink(r.Context(), r.PathValue("artifact"), r.PathValue("id")); err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}
