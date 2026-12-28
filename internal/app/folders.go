package app

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/shellenv"
)

// Folder is a directory of a node, as the project picker lists it.
type Folder struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Git  bool   `json:"git"`
}

// GitHubRepo is a repository of the GitHub account of a node, listed to clone
// it as a new project.
type GitHubRepo struct {
	NameWithOwner string `json:"name_with_owner"`
	URL           string `json:"url"`
	IsPrivate     bool   `json:"is_private"`
	DefaultBranch string `json:"default_branch"`
}

func ListFolders(dir string, showHidden bool) (map[string]any, error) {
	if dir == "" {
		dir, _ = os.UserHomeDir()
	}
	dir = filepath.Clean(normalizeFolderDir(dir))
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, apperr.Wrap(apperr.Invalid, err, "the folder cannot be read")
	}
	folders := []Folder{}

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
	res := map[string]any{"path": dir, "parent": parent, "home": home, "folders": folders}
	if drives := listDrives(); len(drives) > 0 {
		res["drives"] = drives
	}
	return res, nil
}

// OpenFolder opens an existing directory in the operating system's file manager.
func OpenFolder(dir string) error {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return apperr.New(apperr.Invalid, "the folder path is required")
	}
	dir = filepath.Clean(normalizeFolderDir(dir))
	info, err := os.Stat(dir)
	if err != nil {
		return apperr.Wrap(apperr.Invalid, err, "the folder does not exist")
	}
	if !info.IsDir() {
		return apperr.New(apperr.Invalid, "the path is not a folder")
	}
	if err := openFolderInOS(dir); err != nil {
		return apperr.Wrap(apperr.Unavailable, err, "cannot open folder")
	}
	return nil
}

// ListGitHubRepos lists the repositories the gh CLI of this node can see, so
// the project picker can clone one of them.
func ListGitHubRepos(ctx context.Context) ([]GitHubRepo, error) {
	cmd := shellenv.CommandContext(ctx, 0, "gh", "repo", "list", "--limit", "100", "--json", "nameWithOwner,url,isPrivate,defaultBranchRef")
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
