package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/workspace"
)

// Folder is a directory of a node, as the project picker lists it.
type Folder struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Git  bool   `json:"git"`
}

// Checkout is what Dory detects in a folder to create a project from it.
type Checkout = workspace.Checkout

// GitHubRepo is a repository of the GitHub account of a node, listed to clone
// it as a new project.
type GitHubRepo struct {
	NameWithOwner string `json:"name_with_owner"`
	URL           string `json:"url"`
	IsPrivate     bool   `json:"is_private"`
	DefaultBranch string `json:"default_branch"`
}

// mountFolders lets the interface browse the folders of any node to pick
// a project, and record where that node keeps a repository.
func (s *Server) mountFolders(mux *http.ServeMux) {
	here := s.onNode
	mux.HandleFunc("GET /api/nodes/{node}/folders", here(func(w http.ResponseWriter, r *http.Request) {
		dir := r.URL.Query().Get("path")
		if dir == "" {
			dir, _ = os.UserHomeDir()
		}
		dir = filepath.Clean(dir)
		entries, err := os.ReadDir(dir)
		if err != nil {
			writeErr(w, r, apperr.Wrap(apperr.Invalid, err, "the folder cannot be read"))
			return
		}
		folders := []Folder{}
		showHidden := r.URL.Query().Get("hidden") == "true"
		for _, e := range entries {
			if !e.IsDir() || !showHidden && strings.HasPrefix(e.Name(), ".") {
				continue
			}
			p := filepath.Join(dir, e.Name())
			_, err := os.Stat(filepath.Join(p, ".git"))
			folders = append(folders, Folder{Name: e.Name(), Path: p, Git: err == nil})
		}
		sort.Slice(folders, func(i, j int) bool { return strings.ToLower(folders[i].Name) < strings.ToLower(folders[j].Name) })
		home, _ := os.UserHomeDir()
		parent := filepath.Dir(dir)
		if parent == dir {
			parent = ""
		}
		writeJSON(w, http.StatusOK, map[string]any{"path": dir, "parent": parent, "home": home, "folders": folders})
	}))
	mux.HandleFunc("GET /api/nodes/{node}/checkout", here(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, workspace.Inspect(r.Context(), filepath.Clean(r.URL.Query().Get("path"))))
	}))
	mux.HandleFunc("GET /api/nodes/{node}/github/repos", here(func(w http.ResponseWriter, r *http.Request) {
		repos, err := listGitHubRepos(r.Context())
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

// listGitHubRepos lists the repositories the gh CLI of this node can see, so
// the project picker can clone one of them.
func listGitHubRepos(ctx context.Context) ([]GitHubRepo, error) {
	cmd := cmdexec.CommandContext(ctx, "gh", "repo", "list", "--limit", "100", "--json", "nameWithOwner,url,isPrivate,defaultBranchRef")
	var stderr strings.Builder
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		var missing *exec.Error
		if errors.As(err, &missing) {
			return nil, apperr.New(apperr.Unavailable, "gh is not installed on this node")
		}
		detail := strings.TrimSpace(stderr.String())
		if detail == "" {
			detail = err.Error()
		}
		if strings.Contains(strings.ToLower(detail), "auth") {
			return nil, apperr.New(apperr.Unavailable, "gh is not authenticated on this node").With("detail", detail)
		}
		return nil, apperr.Wrap(apperr.Upstream, err, "gh repo list failed").With("detail", detail)
	}
	var listed []struct {
		NameWithOwner string `json:"nameWithOwner"`
		URL           string `json:"url"`
		IsPrivate     bool   `json:"isPrivate"`
		// gh sends null when the repository has no default branch yet.
		DefaultBranchRef *struct {
			Name string `json:"name"`
		} `json:"defaultBranchRef"`
	}
	if err := json.Unmarshal(out, &listed); err != nil {
		return nil, apperr.Wrap(apperr.Internal, err, "cannot read the response of gh")
	}
	repos := make([]GitHubRepo, 0, len(listed))
	for _, l := range listed {
		repo := GitHubRepo{NameWithOwner: l.NameWithOwner, URL: l.URL, IsPrivate: l.IsPrivate}
		if l.DefaultBranchRef != nil {
			repo.DefaultBranch = l.DefaultBranchRef.Name
		}
		repos = append(repos, repo)
	}
	return repos, nil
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
