package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/files"
)

const maxFileWriteBody = 4 << 20 // 4 MiB JSON envelope for up to 2 MiB file content

// mountFiles serves file operations for thread workspaces and local project
// folders. Thread requests route to their owner; project requests stay local.
func (s *Server) mountFiles(mux *http.ServeMux) {
	need := func(w http.ResponseWriter, r *http.Request) bool {
		if s.Files == nil {
			writeErr(w, r, apperr.New(apperr.Unavailable, "this node has no files service"))
			return false
		}
		return true
	}
	project := func(h func(http.ResponseWriter, *http.Request, string)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			id := r.PathValue("id")
			if _, err := s.Store.Projects().Get(r.Context(), id); err != nil {
				writeErr(w, r, err)
				return
			}
			if !need(w, r) {
				return
			}
			h(w, r, id)
		}
	}
	serveEvents := func(w http.ResponseWriter, r *http.Request, id string, subscribe func(context.Context, string) (<-chan files.Event, func(), error)) {
		flusher, ok := w.(http.Flusher)
		if !ok {
			writeErr(w, r, apperr.New(apperr.Unavailable, "streaming not supported"))
			return
		}
		ch, unsub, err := subscribe(r.Context(), id)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		defer unsub()

		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)
		fmt.Fprint(w, "event: hello\ndata: {}\n\n")
		flusher.Flush()

		ping := time.NewTicker(25 * time.Second)
		defer ping.Stop()
		for {
			select {
			case <-r.Context().Done():
				return
			case <-ping.C:
				fmt.Fprint(w, ": ping\n\n")
				flusher.Flush()
			case ev, ok := <-ch:
				if !ok {
					return
				}
				b, err := json.Marshal(ev)
				if err != nil {
					continue
				}
				fmt.Fprintf(w, "event: fs\ndata: %s\n\n", b)
				flusher.Flush()
			}
		}
	}

	mux.HandleFunc("GET /api/threads/{id}/fs/tree", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		if !need(w, r) {
			return
		}
		entries, err := s.Files.List(r.Context(), t.ID, r.URL.Query().Get("path"))
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, entries)
	}))

	mux.HandleFunc("GET /api/threads/{id}/fs/file", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		if !need(w, r) {
			return
		}
		f, err := s.Files.Read(r.Context(), t.ID, r.URL.Query().Get("path"))
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, f)
	}))

	mux.HandleFunc("PUT /api/threads/{id}/fs/file", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		if !need(w, r) {
			return
		}
		var body struct {
			Path            string `json:"path"`
			Content         string `json:"content"`
			ExpectedVersion string `json:"expected_version"`
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxFileWriteBody))
		if err := dec.Decode(&body); err != nil {
			writeErr(w, r, apperr.Wrap(apperr.Invalid, err, "invalid JSON body"))
			return
		}
		f, err := s.Files.Write(r.Context(), t.ID, body.Path, body.Content, body.ExpectedVersion)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, f)
	}))

	mux.HandleFunc("POST /api/threads/{id}/fs/entries", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		var body struct {
			Path string `json:"path"`
			Kind string `json:"kind"`
		}
		if !decode(w, r, &body) || !need(w, r) {
			return
		}
		e, err := s.Files.Create(r.Context(), t.ID, body.Path, body.Kind)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusCreated, e)
	}))

	mux.HandleFunc("POST /api/threads/{id}/fs/move", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		var body struct {
			From string `json:"from"`
			To   string `json:"to"`
		}
		if !decode(w, r, &body) || !need(w, r) {
			return
		}
		e, err := s.Files.Move(r.Context(), t.ID, body.From, body.To)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, e)
	}))

	mux.HandleFunc("DELETE /api/threads/{id}/fs/entries", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		if !need(w, r) {
			return
		}
		if err := s.Files.Delete(r.Context(), t.ID, r.URL.Query().Get("path")); err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))

	mux.HandleFunc("GET /api/threads/{id}/fs/status", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		if !need(w, r) {
			return
		}
		st, err := s.Files.Status(r.Context(), t.ID)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, st)
	}))

	mux.HandleFunc("GET /api/threads/{id}/fs/original", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		if !need(w, r) {
			return
		}
		q := r.URL.Query()
		orig, err := s.Files.Original(r.Context(), t.ID, q.Get("path"), q.Get("base"))
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, orig)
	}))

	mux.HandleFunc("GET /api/threads/{id}/fs/search", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		if !need(w, r) {
			return
		}
		q := r.URL.Query()
		res, err := s.Files.Search(r.Context(), t.ID, files.SearchQuery{
			Query:   q.Get("q"),
			Regex:   q.Get("regex") == "1" || q.Get("regex") == "true",
			Case:    q.Get("case") == "1" || q.Get("case") == "true",
			Word:    q.Get("word") == "1" || q.Get("word") == "true",
			Include: q.Get("include"),
			Ignored: q.Get("ignored") == "1" || q.Get("ignored") == "true",
		})
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, res)
	}))

	mux.HandleFunc("GET /api/threads/{id}/fs/events", s.owned(func(w http.ResponseWriter, r *http.Request, t data.Thread) {
		if !need(w, r) {
			return
		}
		serveEvents(w, r, t.ID, s.Files.Subscribe)
	}))

	mux.HandleFunc("GET /api/projects/{id}/fs/tree", project(func(w http.ResponseWriter, r *http.Request, id string) {
		entries, err := s.Files.ListProject(r.Context(), id, r.URL.Query().Get("path"))
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, entries)
	}))

	mux.HandleFunc("GET /api/projects/{id}/fs/file", project(func(w http.ResponseWriter, r *http.Request, id string) {
		f, err := s.Files.ReadProject(r.Context(), id, r.URL.Query().Get("path"))
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, f)
	}))

	mux.HandleFunc("PUT /api/projects/{id}/fs/file", project(func(w http.ResponseWriter, r *http.Request, id string) {
		var body struct {
			Path            string `json:"path"`
			Content         string `json:"content"`
			ExpectedVersion string `json:"expected_version"`
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxFileWriteBody))
		if err := dec.Decode(&body); err != nil {
			writeErr(w, r, apperr.Wrap(apperr.Invalid, err, "invalid JSON body"))
			return
		}
		f, err := s.Files.WriteProject(r.Context(), id, body.Path, body.Content, body.ExpectedVersion)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, f)
	}))

	mux.HandleFunc("POST /api/projects/{id}/fs/entries", project(func(w http.ResponseWriter, r *http.Request, id string) {
		var body struct {
			Path string `json:"path"`
			Kind string `json:"kind"`
		}
		if !decode(w, r, &body) {
			return
		}
		e, err := s.Files.CreateProject(r.Context(), id, body.Path, body.Kind)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusCreated, e)
	}))

	mux.HandleFunc("POST /api/projects/{id}/fs/move", project(func(w http.ResponseWriter, r *http.Request, id string) {
		var body struct {
			From string `json:"from"`
			To   string `json:"to"`
		}
		if !decode(w, r, &body) {
			return
		}
		e, err := s.Files.MoveProject(r.Context(), id, body.From, body.To)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, e)
	}))

	mux.HandleFunc("DELETE /api/projects/{id}/fs/entries", project(func(w http.ResponseWriter, r *http.Request, id string) {
		if err := s.Files.DeleteProject(r.Context(), id, r.URL.Query().Get("path")); err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))

	mux.HandleFunc("GET /api/projects/{id}/fs/status", project(func(w http.ResponseWriter, r *http.Request, id string) {
		st, err := s.Files.StatusProject(r.Context(), id)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, st)
	}))

	mux.HandleFunc("GET /api/projects/{id}/fs/original", project(func(w http.ResponseWriter, r *http.Request, id string) {
		q := r.URL.Query()
		orig, err := s.Files.OriginalProject(r.Context(), id, q.Get("path"), q.Get("base"))
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, orig)
	}))

	mux.HandleFunc("GET /api/projects/{id}/fs/search", project(func(w http.ResponseWriter, r *http.Request, id string) {
		q := r.URL.Query()
		res, err := s.Files.SearchProject(r.Context(), id, files.SearchQuery{
			Query:   q.Get("q"),
			Regex:   q.Get("regex") == "1" || q.Get("regex") == "true",
			Case:    q.Get("case") == "1" || q.Get("case") == "true",
			Word:    q.Get("word") == "1" || q.Get("word") == "true",
			Include: q.Get("include"),
			Ignored: q.Get("ignored") == "1" || q.Get("ignored") == "true",
		})
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, res)
	}))

	mux.HandleFunc("GET /api/projects/{id}/fs/events", project(func(w http.ResponseWriter, r *http.Request, id string) {
		serveEvents(w, r, id, s.Files.SubscribeProject)
	}))
}

// FilesRoot resolves the root directory for a thread's file explorer.
// Unlike TerminalCwd it never falls back to $HOME.
func (s *Server) FilesRoot(ctx context.Context, threadID string) (string, error) {
	if s.Runtime != nil {
		if dir, err := s.Runtime.Dir(ctx, threadID); err == nil && dir != "" {
			return dir, nil
		}
	}
	if s.Store != nil {
		if t, err := s.Store.Threads().Get(ctx, threadID); err == nil && t.ProjectID != nil {
			if path, err := s.Store.ProjectPath(ctx, *t.ProjectID); err == nil && path != "" {
				return path, nil
			}
			if repo, err := s.Store.ProjectRepository(ctx, *t.ProjectID); err == nil && repo != "" {
				if path, err := s.Store.RepositoryPath(ctx, repo); err == nil && path != "" {
					return path, nil
				}
			}
		}
	}
	return "", apperr.New(apperr.NotFound, "thread has no workspace folder").With("reason", "no_folder")
}

// ProjectFilesRoot resolves the local project folder, without falling back to
// a thread runtime or $HOME.
func (s *Server) ProjectFilesRoot(ctx context.Context, projectID string) (string, error) {
	if s.Store != nil {
		if path, err := s.Store.ProjectPath(ctx, projectID); err == nil && path != "" {
			return path, nil
		}
		if repo, err := s.Store.ProjectRepository(ctx, projectID); err == nil && repo != "" {
			if path, err := s.Store.RepositoryPath(ctx, repo); err == nil && path != "" {
				return path, nil
			}
		}
	}
	return "", apperr.New(apperr.NotFound, "project has no workspace folder").With("reason", "no_folder")
}
