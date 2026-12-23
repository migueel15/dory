package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/files"
)

const maxFileWriteBody = 4 << 20 // 4 MiB JSON envelope for up to 2 MiB file content

// mountFiles serves the workspace file explorer, editor, search and live
// change stream on the node that owns each thread.
func (s *Server) mountFiles(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/threads/{id}/reference-preview", s.owned(s.previewReference))
	need := func(w http.ResponseWriter, r *http.Request) bool {
		if s.Files == nil {
			writeErr(w, r, apperr.New(apperr.Unavailable, "this node has no files service"))
			return false
		}
		return true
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
		flusher, ok := w.(http.Flusher)
		if !ok {
			writeErr(w, r, apperr.New(apperr.Unavailable, "streaming not supported"))
			return
		}
		ch, unsub, err := s.Files.Subscribe(r.Context(), t.ID)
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

// previewReference returns bytes only for this request, never a reusable URL.
func (s *Server) previewReference(w http.ResponseWriter, r *http.Request, t data.Thread) {
	var body struct {
		Path string `json:"path"`
	}
	if !decode(w, r, &body) {
		return
	}
	if s.Runtime == nil || len(body.Path) == 0 || len(body.Path) > 4096 || r.Header.Get("Content-Type") != "application/json" {
		writeErr(w, r, apperr.New(apperr.Invalid, "invalid reference"))
		return
	}
	if !filepath.IsAbs(body.Path) && strings.EqualFold(filepath.Ext(body.Path), ".pdf") {
		dir, err := s.FilesRoot(r.Context(), t.ID)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		root, err := files.NewRoot(dir)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		resolved, err := root.Resolve(body.Path)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		if !strings.EqualFold(filepath.Ext(resolved), ".pdf") {
			writeErr(w, r, apperr.New(apperr.Invalid, "not a PDF"))
			return
		}
		body.Path = filepath.ToSlash(resolved)
	} else {
		ok, err := s.Runtime.HasFileReference(r.Context(), t.ID, body.Path)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		if !ok {
			writeErr(w, r, apperr.New(apperr.Forbidden, "not referenced in this thread"))
			return
		}
	}
	content, kind, err := files.PreviewReference(body.Path)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Type", kind)
	w.Header().Set("Content-Disposition", "attachment")
	_, _ = w.Write(content)
}
