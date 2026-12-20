package api

import (
	"net/http"
	"path/filepath"
	"time"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/workspace"
)

// mountFolders lets the interface browse the folders of any node to pick
// a project, and record where that node keeps a repository.
func (s *Server) mountFolders(mux *http.ServeMux) {
	here := s.onNode
	mux.HandleFunc("GET /api/nodes/{node}/folders", here(func(w http.ResponseWriter, r *http.Request) {
		result, err := app.ListFolders(r.URL.Query().Get("path"), r.URL.Query().Get("hidden") == "true")
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, result)
	}))
	mux.HandleFunc("POST /api/nodes/{node}/folders/open", func(w http.ResponseWriter, r *http.Request) {
		node := r.PathValue("node")
		if node != "local" && node != s.Node.ID {
			writeErr(w, r, apperr.New(apperr.Invalid, "folders can only be opened on the local node"))
			return
		}
		var body struct {
			Path string `json:"path"`
		}
		if !decode(w, r, &body) {
			return
		}
		if err := app.OpenFolder(body.Path); err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /api/nodes/{node}/checkout", here(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, workspace.Inspect(r.Context(), filepath.Clean(r.URL.Query().Get("path"))))
	}))
	mux.HandleFunc("GET /api/nodes/{node}/github/repos", here(func(w http.ResponseWriter, r *http.Request) {
		repos, err := app.ListGitHubRepos(r.Context())
		if err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"repos": repos})
	}))
	mux.HandleFunc("POST /api/nodes/{node}/projects/register", here(func(w http.ResponseWriter, r *http.Request) {
		var body app.RegisterInput
		if !decode(w, r, &body) {
			return
		}
		res, err := s.Projects.Register(r.Context(), body)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		if res.Environment == "" {
			res.Environment = s.Node.ID
		}
		writeJSON(w, http.StatusOK, res)
	}))
	mux.HandleFunc("PUT /api/nodes/{node}/projects/{id}/path", here(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Path string `json:"path"`
		}
		if !decode(w, r, &body) {
			return
		}
		if err := s.Store.SetProjectPath(r.Context(), r.PathValue("id"), body.Path); err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	mux.HandleFunc("PUT /api/nodes/{node}/repositories/{id}/path", here(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Path string `json:"path"`
		}
		if !decode(w, r, &body) {
			return
		}
		// The repository row may still be on its way from the node that created it.
		var err error
		for range 20 {
			if err = s.Store.SetRepositoryPath(r.Context(), r.PathValue("id"), body.Path); err == nil {
				break
			}
			time.Sleep(250 * time.Millisecond)
		}
		if err != nil {
			writeErr(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
}

// onNode runs h here when the path names this node, or forwards it to the
// node it names.
func (s *Server) onNode(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		node := r.PathValue("node")
		if node == "local" || node == s.Node.ID {
			h(w, r)
			return
		}
		if s.Remote == nil || !s.Remote.Forward(w, r, node) {
			writeErr(w, r, apperr.New(apperr.NodeOffline, "the node is not connected"))
		}
	}
}
