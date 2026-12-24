package app

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/workspace"
)

// DefaultProjectsRoot is the per-node default folder where projects are cloned
// when no path is given.
const DefaultProjectsRoot = "~/repos"

type ProjectSettingsProvider interface {
	ProjectSettings() ProjectSettings
}

type ProjectSettings struct {
	Root string
}

// Projects finds projects and links tasks and repositories to them.
type Projects struct {
	Store    *data.Store
	Settings ProjectSettingsProvider
	Node     string
}

// FindInput resolves an id or slug, the closest folder, then a Git remote.
type FindInput struct {
	Project   string
	RemoteURL string
	Path      string
}

// List is every project.
func (a *Projects) List(ctx context.Context) ([]data.Project, error) {
	return a.Store.Projects().ListAll(ctx, data.Filter{})
}

// Find returns the project of the input among projects, or nil if none matches.
func (a *Projects) Find(ctx context.Context, projects []data.Project, in FindInput) (*data.Project, error) {
	for i, p := range projects {
		if in.Project != "" && (p.ID == in.Project || p.Slug == in.Project) {
			return &projects[i], nil
		}
	}
	if in.Project == "" && in.Path != "" {
		// Match the deepest folder, including existing repository checkouts.
		byID := make(map[string]*data.Project, len(projects))
		for i := range projects {
			byID[projects[i].ID] = &projects[i]
		}
		var best *data.Project
		longest := 0
		consider := func(path, id string) {
			rel, err := filepath.Rel(path, in.Path)
			if err == nil && filepath.IsLocal(rel) && len(path) > longest && byID[id] != nil {
				best, longest = byID[id], len(path)
			}
		}
		locs, err := a.Store.ProjectLocations().ListAll(ctx, data.Filter{Fields: data.Fields{"node_id": a.Node}})
		if err != nil {
			return nil, err
		}
		for _, loc := range locs {
			consider(loc.Path, loc.ProjectID)
		}
		paths, err := a.Store.RepositoryPaths(ctx)
		if err != nil {
			return nil, err
		}
		for id, path := range paths {
			if len(path) <= longest {
				continue
			}
			if rel, e := filepath.Rel(path, in.Path); e != nil || !filepath.IsLocal(rel) {
				continue
			}
			if r, e := a.Store.Repositories().Get(ctx, id); e == nil {
				consider(path, r.ProjectID)
			}
		}
		if best != nil {
			return best, nil
		}
	}
	remote := in.RemoteURL
	if remote == "" {
		return nil, nil
	}
	r, err := a.Store.Repositories().Get(ctx, oplog.RepositoryID(remote))
	if errors.Is(err, data.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	for i, p := range projects {
		if p.ID == r.ProjectID {
			return &projects[i], nil
		}
	}
	return nil, nil
}

// Repositories are the repositories of a project.
func (a *Projects) Repositories(ctx context.Context, projectID string) ([]data.Repository, error) {
	return a.Store.Repositories().List(ctx, data.Filter{Fields: map[string]any{"project_id": projectID}})
}

// SetTaskProject moves a task to a project (id or slug), or out of it with an
// empty project. A project with one repository gives it to the task.
func (a *Projects) SetTaskProject(ctx context.Context, taskID, project string) (data.Task, error) {
	store := a.Store
	t, err := store.Tasks().Get(ctx, taskID)
	if err != nil {
		return t, err
	}
	var next *string
	if project != "" {
		p, err := store.Projects().Get(ctx, project)
		if errors.Is(err, data.ErrNotFound) {
			projects, lerr := a.List(ctx)
			if lerr != nil {
				return t, lerr
			}
			for i := range projects {
				if projects[i].Slug == project {
					p, err = projects[i], nil
					break
				}
			}
		}
		if err != nil {
			return t, err
		}
		if p.ID == "" {
			return t, data.ErrInvalid.Msgf("project %s does not exist", project)
		}
		next = &p.ID
	}
	if (t.ProjectID == nil) == (next == nil) && (next == nil || *t.ProjectID == *next) {
		return t, nil
	}
	t.ProjectID, t.RepositoryID = next, nil
	if next != nil {
		if repos, _ := a.Repositories(ctx, *next); len(repos) == 1 {
			t.RepositoryID = &repos[0].ID
		}
	}
	return store.Tasks().PatchIf(ctx, t.ID, t.UpdatedAt, data.Fields{"project_id": t.ProjectID, "repository_id": t.RepositoryID})
}

// FromRepository registers a repository, creating its project if needed.
func (a *Projects) FromRepository(ctx context.Context, name, slug, description, remote, branch string) (data.Repository, error) {
	_, repo, _, err := a.fromRepository(ctx, name, slug, description, remote, branch)
	return repo, err
}

func (a *Projects) fromRepository(ctx context.Context, name, slug, description, remote, branch string) (data.Project, data.Repository, bool, error) {
	remote = strings.TrimSpace(remote)
	if remote == "" {
		return data.Project{}, data.Repository{}, false, data.ErrInvalid.Msgf("remote_url required")
	}
	if repo, err := a.Store.Repositories().Get(ctx, oplog.RepositoryID(remote)); err == nil {
		if p, err := a.Store.Projects().Get(ctx, repo.ProjectID); err == nil {
			return p, repo, false, nil
		}
	}
	projectID := oplog.ProjectID(remote)
	created := false
	p, err := a.Store.Projects().Get(ctx, projectID)
	if errors.Is(err, data.ErrNotFound) {
		p, err = a.Store.Projects().Create(ctx, data.Project{ID: projectID, Name: name, Slug: slug, Description: description})
		if err == nil {
			created = true
		} else if errors.Is(err, data.ErrConflict) {
			if existing, gerr := a.Store.Projects().Get(ctx, projectID); gerr == nil {
				p, err = existing, nil
			}
		}
	}
	if err != nil {
		return data.Project{}, data.Repository{}, false, err
	}
	if branch == "" {
		branch = "main"
	}
	repo, err := a.Store.Repositories().Upsert(ctx, data.Repository{ProjectID: p.ID, RemoteURL: remote, DefaultBranch: branch})
	return p, repo, created, err
}

// RegisterInput describes a checkout to clone or register on this node.
type RegisterInput struct {
	RestoreProjectID string `json:"restore_project_id,omitempty"`
	RemoteURL        string `json:"remote_url,omitempty"`
	Path             string `json:"path,omitempty"`
	Name             string `json:"name,omitempty"`
	Slug             string `json:"slug,omitempty"`
	Description      string `json:"description,omitempty"`
	DefaultBranch    string `json:"default_branch,omitempty"`
}

// RegisteredProject identifies the project created or reused by Register.
type RegisteredProject struct {
	ID   string `json:"id"`
	Slug string `json:"slug"`
	Name string `json:"name"`
}

// RegisteredRepository identifies the repository registered by Register.
type RegisteredRepository struct {
	ID            string `json:"id"`
	RemoteURL     string `json:"remote_url"`
	DefaultBranch string `json:"default_branch"`
}

// RegisterResult is returned by Projects.Register.
type RegisterResult struct {
	Project     RegisteredProject    `json:"project"`
	Created     bool                 `json:"created"`
	Cloned      bool                 `json:"cloned"`
	Repository  RegisteredRepository `json:"repository,omitzero"`
	Environment string               `json:"environment"`
	Path        string               `json:"path"`
}

// Check before cloning so cancellation leaves the destination untouched.
func (a *Projects) registrationProject(ctx context.Context, id, confirmed string) (data.Project, error) {
	rows, err := a.Store.Projects().List(ctx, data.Filter{Fields: data.Fields{"id": id}, IncludeArchived: true})
	if err != nil {
		return data.Project{}, err
	}
	if len(rows) == 0 {
		return data.Project{}, data.ErrNotFound
	}
	p := rows[0]
	if p.ArchivedAt != nil && confirmed != p.ID {
		return data.Project{}, apperr.New(apperr.Conflict, "project is archived").With("reason", "project_archived").With("project_id", p.ID).With("project_name", p.Name)
	}
	return p, nil
}

// Register preserves the selected directory even when Git is rooted above it.
func (a *Projects) Register(ctx context.Context, in RegisterInput) (RegisterResult, error) {
	remote := normalizeRemote(in.RemoteURL)
	dir := strings.TrimSpace(in.Path)
	var err error
	if dir == "" {
		if remote == "" {
			return RegisterResult{}, apperr.New(apperr.Invalid, "remote_url or path is required")
		}
		repoName := workspace.RepoName(remote)
		if repoName == "" {
			return RegisterResult{}, apperr.New(apperr.Invalid, "cannot derive repository name from remote_url")
		}
		root := DefaultProjectsRoot
		if a.Settings != nil {
			if r := strings.TrimSpace(a.Settings.ProjectSettings().Root); r != "" {
				root = r
			}
		}
		root, err = expandHome(root)
		if err != nil {
			return RegisterResult{}, err
		}
		if !filepath.IsAbs(root) {
			return RegisterResult{}, apperr.New(apperr.Invalid, "the projects folder must be an absolute path or start with ~").With("reason", "projects_root_not_absolute")
		}
		dir = filepath.Join(root, repoName)
	} else {
		dir, err = expandHome(dir)
		if err != nil {
			return RegisterResult{}, err
		}
		if !filepath.IsAbs(dir) {
			return RegisterResult{}, apperr.New(apperr.Invalid, "path must be an absolute path or start with ~")
		}
	}

	dir = filepath.Clean(dir)
	rows, err := a.Store.ProjectLocations().ListAll(ctx, data.Filter{Fields: data.Fields{"node_id": a.Node, "path": dir}})
	if err != nil {
		return RegisterResult{}, err
	}
	for _, loc := range rows {
		if remote != "" {
			return RegisterResult{}, apperr.New(apperr.Conflict, "folder already belongs to a project")
		}
		p, err := a.registrationProject(ctx, loc.ProjectID, in.RestoreProjectID)
		if err != nil {
			return RegisterResult{}, err
		}
		if _, err := a.Store.ProjectPath(ctx, p.ID); err != nil {
			return RegisterResult{}, err
		}
		if p.ArchivedAt != nil {
			if err := a.Store.Restore(ctx, "project", p.ID); err != nil {
				return RegisterResult{}, err
			}
		}
		return folderResult(p, dir, a.Node, false), nil
	}

	var archived data.Project
	var existing data.Repository
	checkRemote := func(url string) error {
		repo, err := a.Store.Repositories().Get(ctx, oplog.RepositoryID(url))
		if errors.Is(err, data.ErrNotFound) {
			if in.RestoreProjectID != "" {
				return apperr.New(apperr.Conflict, "repository changed during restoration")
			}
			return nil
		}
		if err != nil {
			return err
		}
		if in.RestoreProjectID != "" && repo.ProjectID != in.RestoreProjectID {
			return apperr.New(apperr.Conflict, "project changed during restoration")
		}
		p, err := a.registrationProject(ctx, repo.ProjectID, in.RestoreProjectID)
		if err != nil {
			return err
		}
		if p.ArchivedAt != nil {
			archived, existing = p, repo
		}
		return nil
	}
	if remote != "" {
		if err := checkRemote(remote); err != nil {
			return RegisterResult{}, err
		}
	}

	var cloned bool
	var chk workspace.Checkout
	switch info, err := os.Stat(dir); {
	case errors.Is(err, os.ErrNotExist):
		if remote == "" {
			return RegisterResult{}, apperr.New(apperr.Invalid, "remote_url is required when path does not exist")
		}
		if err := workspace.Clone(ctx, remote, dir); err != nil {
			return RegisterResult{}, err
		}
		cloned = true
		chk = workspace.Inspect(ctx, dir)
	case err != nil:
		return RegisterResult{}, apperr.Wrap(apperr.Invalid, err, "cannot access path")
	case !info.IsDir():
		return RegisterResult{}, apperr.New(apperr.Invalid, "path exists and is not a directory")
	default:
		entries, err := os.ReadDir(dir)
		if err != nil {
			return RegisterResult{}, apperr.Wrap(apperr.Invalid, err, "cannot read directory")
		}
		if len(entries) == 0 && remote != "" {
			if err := workspace.Clone(ctx, remote, dir); err != nil {
				return RegisterResult{}, err
			}
			cloned = true
			chk = workspace.Inspect(ctx, dir)
		} else {
			chk = workspace.Inspect(ctx, dir)
			if !chk.Git && remote != "" {
				return RegisterResult{}, apperr.New(apperr.Invalid, "path exists, is not empty, and is not a git repository")
			}
			if remote != "" && (chk.Remote == "" || oplog.RepositoryID(chk.Remote) != oplog.RepositoryID(remote)) {
				return RegisterResult{}, apperr.Newf(apperr.Conflict, "checkout origin %q does not match remote_url %q", chk.Remote, remote)
			}
		}
	}

	checkoutPath := chk.GitRoot
	if checkoutPath == "" {
		checkoutPath = dir
	}
	effectiveRemote := strings.TrimSpace(chk.Remote)
	if effectiveRemote == "" {
		effectiveRemote = remote
	}

	if effectiveRemote == "" || filepath.Clean(checkoutPath) != dir {
		if in.RestoreProjectID != "" {
			return RegisterResult{}, apperr.New(apperr.Conflict, "checkout changed during restoration")
		}
		name := strings.TrimSpace(in.Name)
		if name == "" {
			name = filepath.Base(dir)
		}
		slug := strings.TrimSpace(in.Slug)
		if slug == "" {
			slug = slugify(name)
		}
		if slug == "" {
			slug = "project"
		}
		p, err := a.Store.CreateFolderProject(ctx, data.Project{Name: name, Slug: slug, Description: in.Description}, dir)
		if err != nil {
			return RegisterResult{}, err
		}
		return folderResult(p, dir, a.Node, true), nil
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		name = chk.Name
	}
	if name == "" {
		name = workspace.RepoName(effectiveRemote)
	}
	if name == "" {
		name = filepath.Base(checkoutPath)
	}
	slug := strings.TrimSpace(in.Slug)
	if slug == "" {
		slug = slugify(name)
	}
	branch := strings.TrimSpace(in.DefaultBranch)
	if branch == "" {
		branch = chk.DefaultBranch
	}
	if branch == "" {
		branch = "main"
	}

	if remote == "" {
		if err := checkRemote(effectiveRemote); err != nil {
			return RegisterResult{}, err
		}
	}
	p, repo, created := archived, existing, false
	if p.ID == "" {
		p, repo, created, err = a.fromRepository(ctx, name, slug, in.Description, effectiveRemote, branch)
		if err != nil {
			return RegisterResult{}, err
		}
	} else if oplog.RepositoryID(effectiveRemote) != repo.ID {
		return RegisterResult{}, apperr.New(apperr.Conflict, "checkout changed during restoration")
	}
	if err := a.Store.SetRepositoryPath(ctx, repo.ID, checkoutPath); err != nil {
		return RegisterResult{}, err
	}
	if p.ArchivedAt != nil {
		if err := a.Store.Restore(ctx, "project", p.ID); err != nil {
			return RegisterResult{}, err
		}
	}
	return RegisterResult{
		Project:     RegisteredProject{ID: p.ID, Slug: p.Slug, Name: p.Name},
		Created:     created,
		Cloned:      cloned,
		Repository:  RegisteredRepository{ID: repo.ID, RemoteURL: repo.RemoteURL, DefaultBranch: repo.DefaultBranch},
		Environment: a.Node,
		Path:        checkoutPath,
	}, nil
}

// normalizeRemote expands a GitHub shorthand like "owner/repo" into its https
// clone URL, so the name and the clone always use a full remote.
func normalizeRemote(remote string) string {
	remote = strings.TrimSpace(remote)
	if remote == "" || strings.Contains(remote, "://") || strings.Contains(remote, "git@") {
		return remote
	}
	if strings.Count(remote, "/") != 1 || strings.ContainsAny(remote, " \t") {
		return remote
	}
	owner, repo, _ := strings.Cut(remote, "/")
	repo = strings.TrimSuffix(repo, ".git")
	if owner == "" || repo == "" {
		return remote
	}
	return "https://github.com/" + owner + "/" + repo + ".git"
}

func expandHome(p string) (string, error) {
	p = strings.TrimSpace(p)
	if p == "" {
		return "", nil
	}
	if p == "~" || strings.HasPrefix(p, "~/") || strings.HasPrefix(p, `~\`) {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", apperr.Wrap(apperr.Invalid, err, "cannot resolve home directory")
		}
		if p == "~" {
			return filepath.Clean(home), nil
		}
		return filepath.Join(home, p[2:]), nil
	}
	return filepath.Clean(p), nil
}

var diacritics = strings.NewReplacer(
	"á", "a", "à", "a", "â", "a", "ä", "a", "ã", "a", "å", "a",
	"é", "e", "è", "e", "ê", "e", "ë", "e",
	"í", "i", "ì", "i", "î", "i", "ï", "i",
	"ó", "o", "ò", "o", "ô", "o", "ö", "o", "õ", "o",
	"ú", "u", "ù", "u", "û", "u", "ü", "u",
	"ñ", "n", "ç", "c", "ý", "y", "ÿ", "y",
)

// slugify turns a project name into a URL-safe slug matching web/src/components/project-edit.tsx.
func slugify(s string) string {
	s = diacritics.Replace(strings.ToLower(s))
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if r >= 0x0300 && r <= 0x036f {
			continue
		}
		b.WriteRune(r)
	}
	return strings.Trim(slugPattern.ReplaceAllString(b.String(), "-"), "-")
}

// Checkout is the repository and local path of the checkout of a project.
func (a *Projects) Checkout(ctx context.Context, projectID string) (repositoryID, path string, err error) {
	return RepositoryCheckout(ctx, a.Store, &projectID, "")
}

// CreateEmpty creates a project before a Git remote is available.
func (a *Projects) CreateEmpty(ctx context.Context, name, slug, description string) (data.Project, error) {
	name, slug = strings.TrimSpace(name), strings.TrimSpace(slug)
	if slug == "" {
		slug = slugify(name)
	}
	if name == "" || slug == "" {
		return data.Project{}, data.ErrInvalid.Msgf("name and a usable slug are required")
	}
	return a.Store.Projects().Create(ctx, data.Project{Name: name, Slug: slug, Description: description})
}

func folderResult(p data.Project, path, node string, created bool) RegisterResult {
	return RegisterResult{Project: RegisteredProject{ID: p.ID, Slug: p.Slug, Name: p.Name}, Created: created, Path: path, Environment: node}
}
