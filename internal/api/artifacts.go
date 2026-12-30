package api

import (
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/appartifact"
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
	s.mountImages(mux)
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
			Kind      string          `json:"kind"`
			Title     string          `json:"title"`
			Body      string          `json:"body"`
			ProjectID *string         `json:"project_id"`
			ThreadID  string          `json:"thread_id"`
			Metadata  json.RawMessage `json:"metadata"`
		}
		if !decodeArtifact(w, r, &body) {
			return
		}
		a, err := s.Artifacts.Create(r.Context(), app.NewArtifact{Kind: body.Kind, Title: body.Title, Body: body.Body,
			ProjectID: body.ProjectID, ThreadID: body.ThreadID, Metadata: body.Metadata, Author: "user"})
		reply(w, r, http.StatusCreated, a, err)
	})
	mux.HandleFunc("POST /api/artifacts/pdf/upload", func(w http.ResponseWriter, r *http.Request) {
		limit := s.Artifacts.MaxPDFSizeLimit()
		r.Body = http.MaxBytesReader(w, r.Body, limit+(1<<20))
		var raw []byte
		var err error
		if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data") {
			if err = r.ParseMultipartForm(limit); err != nil {
				writeErr(w, r, apperr.Wrap(apperr.PayloadTooLarge, err, "PDF upload too large or invalid"))
				return
			}
			f, _, ferr := r.FormFile("file")
			if ferr != nil {
				writeErr(w, r, apperr.Wrap(apperr.Invalid, ferr, "missing file field"))
				return
			}
			defer f.Close()
			raw, err = io.ReadAll(io.LimitReader(f, limit+1))
		} else {
			raw, err = io.ReadAll(io.LimitReader(r.Body, limit+1))
		}
		if err != nil {
			writeErr(w, r, apperr.Wrap(apperr.Invalid, err, "failed to read PDF"))
			return
		}
		hash, size, err := s.Artifacts.SavePDFBlob(raw)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusCreated, map[string]any{"blob": hash, "size": size})
	})
	mux.HandleFunc("GET /api/artifacts/{id}/pdf", func(w http.ResponseWriter, r *http.Request) {
		a, err := s.Artifacts.Get(r.Context(), r.PathValue("id"))
		if err != nil {
			writeErr(w, r, err)
			return
		}
		if a.Kind != "pdf" {
			writeErr(w, r, data.ErrInvalid.Msgf("artifact %q is not a pdf", a.ID))
			return
		}
		meta, err := app.ParsePDFMetadata(a.Metadata)
		if err != nil || meta.Blob == "" {
			writeErr(w, r, data.ErrNotFound.Msgf("artifact %q has no PDF blob", a.ID))
			return
		}
		etag := `"` + meta.Blob + `"`
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		raw, err := s.Artifacts.ReadPDFBlob(r.Context(), meta.Blob)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
		w.Header().Set("ETag", etag)
		w.Header().Set("Content-Length", strconv.Itoa(len(raw)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(raw)
	})
	mux.HandleFunc("PUT /api/artifacts/{id}/preview", func(w http.ResponseWriter, r *http.Request) {
		rev, _ := strconv.ParseInt(r.URL.Query().Get("revision"), 10, 64)
		raw, err := io.ReadAll(io.LimitReader(r.Body, 8<<20+1))
		if err == nil {
			err = s.Artifacts.SaveWhiteboardPreview(r.Context(), r.PathValue("id"), rev, raw)
		}
		if err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /api/blobs/{sha256}", func(w http.ResponseWriter, r *http.Request) {
		raw, err := s.Artifacts.ReadLocalPDFBlob(r.PathValue("sha256"))
		if err != nil {
			if image, imageErr := s.Artifacts.LocalImage(r.PathValue("sha256"), false); imageErr == nil {
				sendImage(w, image, nil)
				return
			}
		}
		if err != nil {
			writeErr(w, r, err)
			return
		}
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Content-Length", strconv.Itoa(len(raw)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(raw)
	})
	mux.Handle("GET /api/artifact-libs/", http.StripPrefix("/api/artifact-libs/", appartifact.LibHandler()))
	mux.HandleFunc("GET /api/artifacts/{id}/render", func(w http.ResponseWriter, r *http.Request) {
		a, err := s.Artifacts.Get(r.Context(), r.PathValue("id"))
		if err != nil {
			writeErr(w, r, err)
			return
		}
		if a.Kind != "app" {
			writeErr(w, r, data.ErrInvalid.Msgf("artifact %q (kind %q) is not renderable", a.ID, a.Kind))
			return
		}
		dark := r.URL.Query().Get("theme") != "light"
		doc, err := appartifact.RenderApp(a.Body, dark)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", appartifact.CSP)
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, doc)
	})
	mux.HandleFunc("GET /api/artifacts/{id}/data", func(w http.ResponseWriter, r *http.Request) {
		keys, err := s.Artifacts.DataList(r.Context(), r.PathValue("id"))
		reply(w, r, http.StatusOK, keys, err)
	})
	mux.HandleFunc("GET /api/artifacts/{id}/data/{key}", func(w http.ResponseWriter, r *http.Request) {
		key := r.PathValue("key")
		val, err := s.Artifacts.DataGet(r.Context(), r.PathValue("id"), key)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"key": key, "value": val})
	})
	mux.HandleFunc("PUT /api/artifacts/{id}/data/{key}", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Value string `json:"value"`
		}
		if !decodeArtifact(w, r, &body) {
			return
		}
		key := r.PathValue("key")
		if err := s.Artifacts.DataSet(r.Context(), r.PathValue("id"), key, body.Value); err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"key": key, "value": body.Value})
	})
	mux.HandleFunc("DELETE /api/artifacts/{id}/data/{key}", func(w http.ResponseWriter, r *http.Request) {
		if err := s.Artifacts.DataDelete(r.Context(), r.PathValue("id"), r.PathValue("key")); err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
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
