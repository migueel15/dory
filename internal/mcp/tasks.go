package mcp

import (
	"context"
	"net/http"
	"net/url"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/mcp/toolindex"
	"github.com/migueel15/dory/internal/workspace"
)

type createProjectInput struct {
	RemoteURL     string `json:"remote_url,omitempty" jsonschema:"Git remote to clone or register; omit for any existing folder, including Git subdirectories"`
	Path          string `json:"path,omitempty" jsonschema:"Folder on the target node; defaults to <projects folder>/<repository name>"`
	Environment   string `json:"environment,omitempty" jsonschema:"Node id or name (list_environments); defaults to this thread's node, or this node outside a thread"`
	Name          string `json:"name,omitempty" jsonschema:"Project name; defaults to the repository name"`
	Slug          string `json:"slug,omitempty" jsonschema:"Project slug; defaults to slugify(name)"`
	Description   string `json:"description,omitempty"`
	DefaultBranch string `json:"default_branch,omitempty" jsonschema:"Default branch; defaults to the checkout's branch, or main"`
}

type sessionInput struct {
	Project   string `json:"project,omitempty" jsonschema:"Project id or slug"`
	RemoteURL string `json:"remote_url,omitempty" jsonschema:"Git remote fallback when no project or folder matches"`
	Path      string `json:"path,omitempty" jsonschema:"Local path matched against the closest project folder"`
}

type taskListInput struct {
	ProjectID   string `json:"project_id,omitempty"`
	Source      string `json:"source,omitempty" jsonschema:"internal, github or all"`
	Scope       string `json:"scope,omitempty" jsonschema:"all, mine (opened by or assigned to the user), mine_or_unassigned, or project (what each project shows on the kanban)"`
	IssueNumber int64  `json:"issue_number,omitempty" jsonschema:"Only the tasks of this issue"`
	Open        bool   `json:"open,omitempty" jsonschema:"Leave out done and cancelled tasks"`
	Limit       int    `json:"limit,omitempty" jsonschema:"Max tasks to return; default 50"`
}

type idInput struct {
	ID     string `json:"id,omitempty" jsonschema:"Task UUID"`
	Repo   string `json:"repo,omitempty" jsonschema:"owner/repo for a GitHub issue"`
	Number int64  `json:"number,omitempty" jsonschema:"GitHub issue number"`
}

func resolveTaskID(ctx context.Context, tasks *app.Tasks, id, repo string, number int64) (string, error) {
	if id != "" {
		return id, nil
	}
	if repo == "" || number <= 0 {
		return "", apperr.New(apperr.Invalid, "id or repo + number required")
	}
	return tasks.IssueTaskID(ctx, repo, number)
}

type taskInput struct {
	ID           string   `json:"id,omitempty" jsonschema:"Set to update an existing task"`
	ProjectID    string   `json:"project_id,omitempty"`
	RepositoryID string   `json:"repository_id,omitempty"`
	Title        string   `json:"title,omitempty"`
	Description  string   `json:"description,omitempty" jsonschema:"What to change and how to check it"`
	IssueNumber  int64    `json:"issue_number,omitempty"`
	PRNumber     int64    `json:"pr_number,omitempty" jsonschema:"Legacy task field. Use link_pull to associate a PR with its thread."`
	Stage        string   `json:"stage,omitempty" jsonschema:"inbox, ready, validating, done or cancelled. Set validating when implementation is finished and ready for user review (even if the PR is still a draft). done only for a task without an unmerged pull request."`
	DependsOn    []string `json:"depends_on,omitempty" jsonschema:"Ids of tasks that must finish first"`
}

type dependencyInput struct {
	TaskID      string `json:"task_id" jsonschema:"The task that waits"`
	DependsOnID string `json:"depends_on_id" jsonschema:"The task that must finish first"`
}

func addTaskTools(ts *toolset, s *Deps) {
	ts.group("tasks", toolindex.ScopeCode)
	store := s.Store
	add(ts, "session_start", "Index of projects and, if found, the project's repositories, open tasks and memory titles. Only when you lack the project or need its backlog; read details with get_task and recall.", func(ctx context.Context, in sessionInput) (any, error) {
		return s.Session.Start(ctx, app.FindInput{Project: in.Project, RemoteURL: in.RemoteURL, Path: in.Path})
	})
	addProjectTools(ts, s)
	add(ts, "list_projects", "List projects with id, slug and name. Include archived projects to find ids for restore_project.", func(ctx context.Context, in struct {
		IncludeArchived bool `json:"include_archived,omitempty"`
	}) (any, error) {
		if in.IncludeArchived {
			return store.Projects().ListAll(ctx, data.Filter{IncludeArchived: true})
		}
		return s.Projects.List(ctx)
	})
	add(ts, "create_project", "Register any existing folder (Git optional, preserves subdirectories) or clone a remote repository into a project on this node or another connected node.", func(ctx context.Context, in createProjectInput) (any, error) {
		node, err := projectNode(ctx, s, in.Environment)
		if err != nil {
			return nil, err
		}
		req := app.RegisterInput{
			RemoteURL:     in.RemoteURL,
			Path:          in.Path,
			Name:          in.Name,
			Slug:          in.Slug,
			Description:   in.Description,
			DefaultBranch: in.DefaultBranch,
		}
		if node == s.Node.ID {
			res, err := s.Projects.Register(ctx, req)
			if err != nil {
				return nil, err
			}
			if res.Environment == "" {
				res.Environment = node
			}
			return res, nil
		}
		cloneCtx, cancel := context.WithTimeout(ctx, workspace.CloneTimeout)
		defer cancel()
		var res app.RegisterResult
		if err := s.PeerClient.Call(cloneCtx, node, http.MethodPost, "/api/nodes/"+url.PathEscape(node)+"/projects/register", req, &res); err != nil {
			return nil, err
		}
		if res.Environment == "" {
			res.Environment = node
		}
		return res, nil
	})
	add(ts, "list_tasks", "Index of tasks (internal and GitHub issues): id, source, title, column, reason, PR summary and blockers. Filter by project_id, source, scope or open. Returns tasks plus truncated and more when the limit cuts results.", func(ctx context.Context, in taskListInput) (any, error) {
		limit := in.Limit
		if limit <= 0 {
			limit = 50
		}
		if in.IssueNumber != 0 {
			cards, err := s.Tasks.ListCards(ctx, app.ListInput{ProjectID: in.ProjectID, IssueNumber: in.IssueNumber, Open: in.Open})
			if err != nil {
				return nil, err
			}
			return listResult("tasks", app.TaskIndex(cards), limit), nil
		}
		viewer := ""
		if s.GitHub != nil {
			viewer, _ = s.GitHub.Viewer(ctx)
		}
		cards, err := s.Tasks.BoardMulti(ctx, app.TaskFilter{
			ProjectID: in.ProjectID,
			Source:    in.Source,
			Scope:     in.Scope,
			Open:      in.Open,
			Viewer:    viewer,
		})
		if err != nil {
			return nil, err
		}
		return listResult("tasks", app.TaskIndex(cards), limit), nil
	})
	add(ts, "get_task", "Read one task by id or repo+number: description, column, PRs, threads, current plan and dependencies.", func(ctx context.Context, in idInput) (any, error) {
		tid, err := resolveTaskID(ctx, s.Tasks, in.ID, in.Repo, in.Number)
		if err != nil {
			return nil, err
		}
		return s.Tasks.Detail(ctx, tid)
	})
	add(ts, "set_task_state", "Change a task's state (open, done or cancelled, with optional reason for GitHub issues).", func(ctx context.Context, in struct {
		ID     string `json:"id,omitempty"`
		Repo   string `json:"repo,omitempty"`
		Number int64  `json:"number,omitempty"`
		State  string `json:"state" jsonschema:"open, done or cancelled"`
		Reason string `json:"reason,omitempty" jsonschema:"COMPLETED or NOT_PLANNED for GitHub issues"`
	}) (any, error) {
		tid, err := resolveTaskID(ctx, s.Tasks, in.ID, in.Repo, in.Number)
		if err != nil {
			return nil, err
		}
		return s.Tasks.SetState(ctx, tid, app.TaskStateInput{State: in.State, Reason: in.Reason})
	})
	add(ts, "comment_task", "Add a comment to an external task (GitHub issue).", func(ctx context.Context, in struct {
		ID     string `json:"id,omitempty"`
		Repo   string `json:"repo,omitempty"`
		Number int64  `json:"number,omitempty"`
		Body   string `json:"body"`
	}) (any, error) {
		tid, err := resolveTaskID(ctx, s.Tasks, in.ID, in.Repo, in.Number)
		if err != nil {
			return nil, err
		}
		return s.Tasks.Comment(ctx, tid, in.Body)
	})
	add(ts, "save_task", "Create a task, or change its title, description, issue or stage (inbox, ready, validating, done, cancelled). Set validating when the whole task is complete and ready for review; done only without an unmerged pull request.", func(ctx context.Context, in taskInput) (any, error) {
		return s.Tasks.Save(ctx, app.SaveInput{ID: in.ID, ProjectID: in.ProjectID, RepositoryID: in.RepositoryID, Title: in.Title, Description: in.Description,
			IssueNumber: in.IssueNumber, PRNumber: in.PRNumber, Stage: in.Stage, DependsOn: in.DependsOn})
	})
	add(ts, "set_task_project", "Move a task to a project, or out of it with an empty project_id.", func(ctx context.Context, in struct {
		TaskID    string `json:"task_id"`
		ProjectID string `json:"project_id,omitempty" jsonschema:"Project id or slug; empty to unlink the task from its project"`
	}) (any, error) {
		if _, err := s.Tasks.Adopt(ctx, in.TaskID); err != nil {
			return nil, err
		}
		return s.Projects.SetTaskProject(ctx, in.TaskID, in.ProjectID)
	})
	add(ts, "ensure_thread_task", "Get this conversation's task, creating and linking one if it has none. Use it before writing a plan. Safe to retry.", func(ctx context.Context, in struct {
		Title       string `json:"title,omitempty" jsonschema:"Concise title for a new task"`
		Description string `json:"description,omitempty" jsonschema:"Description for a new task"`
		TaskID      string `json:"task_id,omitempty" jsonschema:"Link this conversation to this existing task instead of creating one"`
		IssueNumber int64  `json:"issue_number,omitempty" jsonschema:"GitHub issue number to reuse or attach to the task"`
		PRNumber    int64  `json:"pr_number,omitempty" jsonschema:"Legacy task field. Use link_pull to associate a PR with its thread."`
	}) (any, error) {
		id, _ := ctx.Value(threadKey{}).(string)
		if id == "" {
			return nil, apperr.New(apperr.Invalid, "ensure_thread_task only works inside a Dory thread")
		}
		if in.TaskID != "" {
			if _, err := s.Tasks.LinkThread(ctx, id, in.TaskID, false); err != nil {
				return nil, err
			}
			if in.PRNumber != 0 {
				_, _ = store.Tasks().Patch(ctx, in.TaskID, data.Fields{"pr_number": in.PRNumber})
			}
			return store.Tasks().Get(ctx, in.TaskID)
		}
		if in.IssueNumber != 0 {
			th, err := store.Threads().Get(ctx, id)
			if err != nil {
				return nil, err
			}
			if th.TaskID != nil && *th.TaskID != "" {
				cur, err := store.Tasks().Get(ctx, *th.TaskID)
				if err != nil {
					return nil, err
				}
				if in.PRNumber != 0 && cur.PRNumber == nil {
					if patched, err := store.Tasks().Patch(ctx, cur.ID, data.Fields{"pr_number": in.PRNumber}); err == nil {
						return patched, nil
					}
				}
				return cur, nil
			}
			var repoID string
			if repo, _, err := resolveRepo(ctx, store, "", id); err == nil {
				repoID = repo.ID
				if held, err := store.Tasks().ListAll(ctx, data.Filter{Fields: map[string]any{"source": "github", "repository_id": repo.ID, "number": in.IssueNumber}}); err == nil && len(held) > 0 {
					t := held[0]
					if _, err := store.LinkThread(ctx, id, t.ID, false); err != nil {
						return nil, err
					}
					if in.PRNumber != 0 {
						if patched, err := store.Tasks().Patch(ctx, t.ID, data.Fields{"pr_number": in.PRNumber}); err == nil {
							return patched, nil
						}
					}
					return t, nil
				}
				if s.Tasks != nil {
					if adopted, err := s.Tasks.AdoptIssue(ctx, repo.ID, in.IssueNumber); err == nil {
						if _, err := store.LinkThread(ctx, id, adopted.ID, false); err != nil {
							return nil, err
						}
						if in.PRNumber != 0 {
							if patched, err := store.Tasks().Patch(ctx, adopted.ID, data.Fields{"pr_number": in.PRNumber}); err == nil {
								return patched, nil
							}
						}
						return adopted, nil
					}
				}
			}
			return store.EnsureThreadTaskWith(ctx, id, data.EnsureTaskInput{
				Title:        in.Title,
				Description:  in.Description,
				RepositoryID: repoID,
				IssueNumber:  in.IssueNumber,
				PRNumber:     in.PRNumber,
			})
		}
		return store.EnsureThreadTaskWith(ctx, id, data.EnsureTaskInput{
			Title:       in.Title,
			Description: in.Description,
			PRNumber:    in.PRNumber,
		})
	})
	add(ts, "link_thread", "Link a thread (this one by default) to an existing task. replace moves it from another task.", func(ctx context.Context, in struct {
		ThreadID string `json:"thread_id,omitempty" jsonschema:"Thread to link; empty for this conversation"`
		TaskID   string `json:"task_id"`
		Replace  bool   `json:"replace,omitempty" jsonschema:"Move the thread when it is linked to another task"`
	}) (any, error) {
		id, err := threadID(ctx, in.ThreadID)
		if err != nil {
			return nil, err
		}
		return s.Tasks.LinkThread(ctx, id, in.TaskID, in.Replace)
	})
	add(ts, "unlink_thread", "Unlink a thread (this one by default) from its task.", func(ctx context.Context, in struct {
		ThreadID string `json:"thread_id,omitempty" jsonschema:"Thread to unlink; empty for this conversation"`
	}) (any, error) {
		id, err := threadID(ctx, in.ThreadID)
		if err != nil {
			return nil, err
		}
		return store.UnlinkThread(ctx, id)
	})
	add(ts, "list_task_threads", "List the threads of a task with title, node and status.", func(ctx context.Context, in planReadInput) (any, error) {
		threads, err := store.Threads().ListAll(ctx, data.Filter{Fields: map[string]any{"task_id": in.TaskID}})
		if err != nil {
			return nil, err
		}
		out := make([]map[string]any, len(threads))
		for i, t := range threads {
			out[i] = map[string]any{"id": t.ID, "title": t.Title, "node_id": t.NodeID, "status": t.Status, "branch": t.Branch}
		}
		return out, nil
	})
	add(ts, "add_task_dependency", "Make a task wait until another finishes.", func(ctx context.Context, in dependencyInput) (any, error) {
		return s.Tasks.AddDependency(ctx, in.TaskID, in.DependsOnID)
	})
	add(ts, "remove_task_dependency", "Remove a blocker from a task.", func(ctx context.Context, in dependencyInput) (any, error) {
		if err := store.RemoveDependency(ctx, in.TaskID, in.DependsOnID); err != nil {
			return nil, err
		}
		return map[string]any{"removed": true}, nil
	})
}
