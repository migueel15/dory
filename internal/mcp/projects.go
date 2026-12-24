package mcp

import (
	"context"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/workspace"
)

func projectNode(ctx context.Context, s *Deps, environment string) (string, error) {
	var node string
	if id := caller(ctx); id != "" && s.Store != nil {
		if th, err := s.Store.Threads().Get(ctx, id); err == nil {
			node = th.NodeID
		}
	}
	if environment != "" {
		node = environment
	}
	return findEnvironment(ctx, s, node)
}

type projectRef struct {
	ProjectID string `json:"project_id" jsonschema:"Project id from list_projects"`
}

type projectEdit struct {
	ProjectID   string  `json:"project_id"`
	Name        *string `json:"name,omitempty"`
	Slug        *string `json:"slug,omitempty"`
	Description *string `json:"description,omitempty"`
	Icon        *string `json:"icon,omitempty" jsonschema:"ph:Rocket, emoji:🚀, mono:AB or empty to reset"`
	Color       *string `json:"color,omitempty" jsonschema:"blue, green, amber, red, violet, pink, cyan or empty to reset"`
	BoardScope  *string `json:"board_scope,omitempty" jsonschema:"Issues without a Dory task shown on the kanban: mine (default), mine_or_unassigned, all or none"`
}

func addProjectTools(ts *toolset, s *Deps) {
	store := s.Store
	add(ts, "get_project", "Get a project with its repositories and checkout paths by node. To continue in another project use thread_create with project and a summary in prompt.", func(ctx context.Context, in projectRef) (any, error) {
		p, err := store.Projects().Get(ctx, in.ProjectID)
		if err != nil {
			return nil, err
		}
		repos, err := store.Repositories().ListAll(ctx, data.Filter{Fields: map[string]any{"project_id": p.ID}})
		if err != nil {
			return nil, err
		}
		locations := []data.RepositoryLocation{}
		for _, repo := range repos {
			rows, err := store.RepositoryLocations().ListAll(ctx, data.Filter{Fields: map[string]any{"repository_id": repo.ID}})
			if err != nil {
				return nil, err
			}
			locations = append(locations, rows...)
		}
		folders, err := store.ProjectLocations().ListAll(ctx, data.Filter{Fields: data.Fields{"project_id": p.ID}})
		if err != nil {
			return nil, err
		}
		return map[string]any{"project": p, "folders": folders, "repositories": repos, "locations": locations}, nil
	})
	add(ts, "create_empty_project", "Create a project without Git. For an existing folder or a clone use create_project.", func(ctx context.Context, in struct {
		Name        string `json:"name"`
		Slug        string `json:"slug,omitempty"`
		Description string `json:"description,omitempty"`
	}) (any, error) {
		return s.Projects.CreateEmpty(ctx, in.Name, in.Slug, in.Description)
	})
	add(ts, "update_project", "Rename a project or edit its slug, description, icon, color and kanban issue scope. Omitted fields stay unchanged.", func(ctx context.Context, in projectEdit) (any, error) {
		fields := data.Fields{}
		for key, v := range map[string]*string{"name": in.Name, "slug": in.Slug, "description": in.Description, "icon": in.Icon, "color": in.Color, "board_scope": in.BoardScope} {
			if v == nil {
				continue
			}
			value := strings.TrimSpace(*v)
			if (key == "name" || key == "slug") && value == "" {
				return nil, data.ErrInvalid.Msgf("%s cannot be blank", key)
			}
			fields[key] = value
		}
		if len(fields) == 0 {
			return nil, data.ErrInvalid.Msgf("provide a field to update")
		}
		if in.Color != nil {
			switch fields["color"] {
			case "", "blue", "green", "amber", "red", "violet", "pink", "cyan":
			default:
				return nil, data.ErrInvalid.Msgf("unsupported project color")
			}
		}
		if in.BoardScope != nil {
			switch fields["board_scope"] {
			case "", "mine", "mine_or_unassigned", "all", "none":
			default:
				return nil, data.ErrInvalid.Msgf("unsupported board scope")
			}
		}
		if in.Icon != nil && fields["icon"] != "" {
			prefix, value, ok := strings.Cut(fields["icon"].(string), ":")
			if !ok || strings.TrimSpace(value) == "" || (prefix != "ph" && prefix != "emoji" && prefix != "mono") {
				return nil, data.ErrInvalid.Msgf("use ph:, emoji: or mono:")
			}
		}
		if _, err := store.Projects().Get(ctx, in.ProjectID); err != nil {
			return nil, err
		}
		return store.Projects().Patch(ctx, in.ProjectID, fields)
	})
	add(ts, "archive_project", "Move a project to the trash without removing files. Restorable until trash retention expires.", func(ctx context.Context, in projectRef) (any, error) {
		if err := store.Projects().Archive(ctx, in.ProjectID); err != nil {
			return nil, err
		}
		return in, nil
	})
	add(ts, "restore_project", "Restore a project from the trash. Find its id with list_projects(include_archived=true).", func(ctx context.Context, in projectRef) (any, error) {
		if err := store.Restore(ctx, "project", in.ProjectID); err != nil {
			return nil, err
		}
		return store.Projects().Get(ctx, in.ProjectID)
	})
	add(ts, "link_project_repository", "Attach a Git remote to an empty project without cloning or moving an existing repository. Then use set_repository_path.", func(ctx context.Context, in struct {
		ProjectID     string `json:"project_id"`
		RemoteURL     string `json:"remote_url"`
		DefaultBranch string `json:"default_branch,omitempty"`
	}) (any, error) {
		if _, err := store.Projects().Get(ctx, in.ProjectID); err != nil {
			return nil, err
		}
		if folders, err := store.ProjectLocations().List(ctx, data.Filter{Fields: data.Fields{"project_id": in.ProjectID}, Limit: 1}); err != nil {
			return nil, err
		} else if len(folders) > 0 {
			return nil, data.ErrConflict.Msgf("project already has a folder")
		}
		if existing, err := store.ProjectRepository(ctx, in.ProjectID); err != nil {
			return nil, err
		} else if existing != "" {
			return nil, data.ErrConflict.Msgf("project already has a repository")
		}
		branch := strings.TrimSpace(in.DefaultBranch)
		if branch == "" {
			branch = "main"
		}
		return store.Repositories().Create(ctx, data.Repository{ProjectID: in.ProjectID, RemoteURL: strings.TrimSpace(in.RemoteURL), DefaultBranch: branch})
	})
	addProjectNodeTools(ts, s)
}

func addProjectNodeTools(ts *toolset, s *Deps) {
	add(ts, "list_project_folders", "Browse folders and Git checkouts on an environment (default thread node). Omit path for home.", func(ctx context.Context, in struct {
		Environment string `json:"environment,omitempty"`
		Path        string `json:"path,omitempty"`
		Hidden      bool   `json:"hidden,omitempty"`
	}) (any, error) {
		node, err := projectNode(ctx, s, in.Environment)
		if err != nil {
			return nil, err
		}
		if node == s.Node.ID {
			return app.ListFolders(in.Path, in.Hidden)
		}
		q := url.Values{"path": {in.Path}}
		if in.Hidden {
			q.Set("hidden", "true")
		}
		var result map[string]any
		err = s.PeerClient.Call(ctx, node, http.MethodGet, "/api/nodes/"+url.PathEscape(node)+"/folders?"+q.Encode(), nil, &result)
		return result, err
	})
	add(ts, "get_project_checkout", "Inspect a folder on an environment for Git origin and default branch before registering it.", func(ctx context.Context, in struct {
		Environment string `json:"environment,omitempty"`
		Path        string `json:"path"`
	}) (any, error) {
		if in.Path == "" {
			return nil, data.ErrInvalid.Msgf("path required")
		}
		node, err := projectNode(ctx, s, in.Environment)
		if err != nil {
			return nil, err
		}
		if node == s.Node.ID {
			return workspace.Inspect(ctx, filepath.Clean(in.Path)), nil
		}
		var result workspace.Checkout
		err = s.PeerClient.Call(ctx, node, http.MethodGet, "/api/nodes/"+url.PathEscape(node)+"/checkout?path="+url.QueryEscape(in.Path), nil, &result)
		return result, err
	})
	add(ts, "list_github_repositories", "List GitHub repositories available to clone on an environment (default thread node).", func(ctx context.Context, in struct {
		Environment string `json:"environment,omitempty"`
	}) (any, error) {
		node, err := projectNode(ctx, s, in.Environment)
		if err != nil {
			return nil, err
		}
		if node == s.Node.ID {
			return app.ListGitHubRepos(ctx)
		}
		var result struct {
			Repos []app.GitHubRepo `json:"repos"`
		}
		err = s.PeerClient.Call(ctx, node, http.MethodGet, "/api/nodes/"+url.PathEscape(node)+"/github/repos", nil, &result)
		return result.Repos, err
	})
	add(ts, "set_project_path", "Choose an existing folder for a folder project on a node. Git is optional. For a registered repository use set_repository_path.", func(ctx context.Context, in struct {
		ProjectID   string `json:"project_id"`
		Path        string `json:"path"`
		Environment string `json:"environment,omitempty"`
	}) (any, error) {
		node, err := projectNode(ctx, s, in.Environment)
		if err != nil {
			return nil, err
		}
		if _, err = s.Store.Projects().Get(ctx, in.ProjectID); err != nil {
			return nil, err
		}
		if node == s.Node.ID {
			err = s.Store.SetProjectPath(ctx, in.ProjectID, in.Path)
		} else {
			err = s.PeerClient.Call(ctx, node, http.MethodPut, "/api/nodes/"+url.PathEscape(node)+"/projects/"+url.PathEscape(in.ProjectID)+"/path", map[string]string{"path": in.Path}, nil)
		}
		if err != nil {
			return nil, err
		}
		in.Environment = node
		return in, nil
	})
	add(ts, "set_repository_path", "Set a repository's Git checkout on an environment (default thread node). Pass an explicit empty path to unlink without deleting files.", func(ctx context.Context, in struct {
		Environment  string  `json:"environment,omitempty"`
		RepositoryID string  `json:"repository_id"`
		Path         *string `json:"path"`
	}) (any, error) {
		if in.Path == nil {
			return nil, data.ErrInvalid.Msgf("path required")
		}
		if _, err := s.Store.Repositories().Get(ctx, in.RepositoryID); err != nil {
			return nil, err
		}
		node, err := projectNode(ctx, s, in.Environment)
		if err != nil {
			return nil, err
		}
		if node == s.Node.ID {
			err = s.Store.SetRepositoryPath(ctx, in.RepositoryID, *in.Path)
		} else {
			err = s.PeerClient.Call(ctx, node, http.MethodPut, "/api/nodes/"+url.PathEscape(node)+"/repositories/"+url.PathEscape(in.RepositoryID)+"/path", map[string]string{"path": *in.Path}, nil)
		}
		if err != nil {
			return nil, err
		}
		in.Environment = node
		return in, nil
	})
}
