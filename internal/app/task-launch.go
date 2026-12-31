package app

import (
	"context"
	"fmt"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/mesh/peerapi"
)

// LaunchInput chooses how an implementation thread starts; Text replaces the
// generated first message.
type LaunchInput struct {
	Node        string
	Provider    string
	Model       string
	Effort      string
	RuntimeMode string
	Worktree    *bool
	BaseBranch  string
	Text        string
}

// ImplementationTask validates both a new launch and a continuation.
func (a *Tasks) ImplementationTask(ctx context.Context, id string, requirePlan bool) (data.Task, error) {
	t, err := a.Adopt(ctx, id)
	if err != nil {
		return t, err
	}
	plan, err := a.Plans.Document(ctx, t.ID)
	if err != nil {
		return t, err
	}
	if (requirePlan || plan.ID != "") && plan.AcceptedAt == nil {
		return t, apperr.New(apperr.PlanNotAccepted, "accept the task plan before implementing it")
	}
	card, err := a.Card(ctx, t.ID)
	if err != nil {
		return t, err
	}
	if len(card.Blockers) > 0 {
		return t, apperr.New(apperr.Conflict, "resolve task dependencies before implementing")
	}
	return t, nil
}

// Launch starts an implementation thread for a task on this node or on in.Node,
// in a new worktree by default. It returns the thread id and the branch.
func (a *Tasks) Launch(ctx context.Context, taskID string, in LaunchInput) (threadID, branch string, err error) {
	t, err := a.ImplementationTask(ctx, taskID, false)
	if err != nil {
		return "", "", err
	}
	fields := data.Fields{}
	if t.RepositoryID == nil && t.ProjectID != nil {
		repos, _ := a.Store.Repositories().List(ctx, data.Filter{Fields: map[string]any{"project_id": *t.ProjectID}})
		if len(repos) == 1 {
			t.RepositoryID = &repos[0].ID
			fields["repository_id"] = repos[0].ID
		}
	}
	if t.RepositoryID == nil {
		if t.ProjectID == nil {
			return "", "", apperr.New(apperr.NoRepository, "the task needs a repository or folder")
		}
		folders, err := a.Store.ProjectLocations().List(ctx, data.Filter{Fields: data.Fields{"project_id": *t.ProjectID}, Limit: 1})
		if err != nil {
			return "", "", err
		}
		if len(folders) == 0 {
			return "", "", apperr.New(apperr.NoRepository, "the task needs a repository or folder")
		}
		text := in.Text
		if text == "" {
			text = a.Prompt(ctx, t)
		}
		th, err := a.Threads.Create(ctx, CreateThread{Node: in.Node, CreateThreadRequest: peerapi.CreateThreadRequest{ProjectID: t.ProjectID, TaskID: &t.ID, Provider: in.Provider, Model: in.Model, Effort: in.Effort, RuntimeMode: in.RuntimeMode, Title: t.Title, Kind: "implement", Text: text, BaseBranch: in.BaseBranch}})
		return th.ID, th.Branch, err
	}
	if in.Node == "" || in.Node == "local" {
		in.Node = a.Node
	}
	if in.Node == a.Node {
		if _, _, err = RepositoryCheckout(ctx, a.Store, t.ProjectID, *t.RepositoryID); err != nil {
			return "", "", err
		}
	}
	// An explicit new worktree must not check out the task's previous
	// branch. Let the destination node name a fresh branch against its
	// own refs, including when we cannot see the remote checkout here.
	if in.Worktree != nil && (!*in.Worktree || t.Branch != "" || in.Node != a.Node) {
		t.Branch = ""
		prompt := in.Text
		if prompt == "" {
			prompt = a.Prompt(ctx, t)
		}
		th, err := a.Threads.Create(ctx, CreateThread{Node: in.Node, CreateThreadRequest: peerapi.CreateThreadRequest{
			ProjectID: t.ProjectID, RepositoryID: *t.RepositoryID, TaskID: &t.ID, Provider: in.Provider, Model: in.Model,
			Effort: in.Effort, RuntimeMode: in.RuntimeMode, Title: t.Title, Kind: "implement", Text: prompt, Worktree: in.Worktree, BaseBranch: in.BaseBranch,
		}})
		return th.ID, th.Branch, err
	}
	if in.BaseBranch == "" {
		repo, _ := a.Store.Repositories().Get(ctx, *t.RepositoryID)
		in.BaseBranch = repo.DefaultBranch
	}
	if len(fields) > 0 {
		if t, err = a.Store.Tasks().PatchIf(ctx, t.ID, t.UpdatedAt, fields); err != nil {
			return "", "", err
		}
	}
	prompt := in.Text
	if prompt == "" {
		prompt = a.Prompt(ctx, t)
	}
	worktree := true
	th, err := a.Threads.Create(ctx, CreateThread{Node: in.Node, CreateThreadRequest: peerapi.CreateThreadRequest{
		ProjectID: t.ProjectID, RepositoryID: *t.RepositoryID, TaskID: &t.ID, Provider: in.Provider, Model: in.Model,
		Effort: in.Effort, RuntimeMode: in.RuntimeMode, Title: t.Title, Kind: "implement", Text: prompt, Worktree: &worktree, Branch: t.Branch, BaseBranch: in.BaseBranch,
	}})
	if err != nil {
		return "", "", err
	}
	branch = t.Branch
	if branch == "" && th.Branch != "" {
		branch = th.Branch
		_, _ = a.Store.Tasks().PatchIf(ctx, t.ID, t.UpdatedAt, data.Fields{"branch": branch})
	}
	return th.ID, branch, nil
}

// TaskBranchContext returns the task metadata used by background branch naming.
func (a *Tasks) TaskBranchContext(ctx context.Context, taskID string) (BranchContext, error) {
	t, err := a.Store.Tasks().Get(ctx, taskID)
	if err != nil {
		return BranchContext{}, err
	}
	issueNum := 0
	if t.Number != nil {
		issueNum = int(*t.Number)
	} else if t.IssueNumber != nil {
		issueNum = int(*t.IssueNumber)
	}
	return BranchContext{
		Title:       t.Title,
		IssueNumber: issueNum,
		Description: t.Description,
	}, nil
}

// RenameTaskBranch updates the task's branch only if it still references oldBranch.
func (a *Tasks) RenameTaskBranch(ctx context.Context, taskID, oldBranch, newBranch string) error {
	if taskID == "" || oldBranch == "" || newBranch == "" || oldBranch == newBranch {
		return nil
	}
	t, err := a.Store.Tasks().Get(ctx, taskID)
	if err != nil || t.Branch != oldBranch {
		return err
	}
	_, err = a.Store.Tasks().PatchIf(ctx, t.ID, t.UpdatedAt, data.Fields{"branch": newBranch})
	return err
}

// Prompt is the first message of an implementation thread.
func (a *Tasks) Prompt(ctx context.Context, t data.Task) string {
	var b strings.Builder
	if t.RepositoryID == nil {
		fmt.Fprintf(&b, "Implementa esta tarea de Dory (id %s) en la carpeta del proyecto.\n\n# %s\n\n%s\n", t.ID, t.Title, t.Description)
	} else if t.Branch == "" {
		fmt.Fprintf(&b, "Implementa esta tarea de Dory (id %s) en la rama actual de este hilo.\n\n# %s\n\n%s\n", t.ID, t.Title, t.Description)
	} else {
		fmt.Fprintf(&b, "Implementa esta tarea de Dory (id %s) en la rama %s.\n\n# %s\n\n%s\n", t.ID, t.Branch, t.Title, t.Description)
	}
	issue := ""
	if n := t.IssueNumber; t.Source == "github" && t.Number != nil {
		issue = fmt.Sprint(*t.Number)
		fmt.Fprintf(&b, "\nIssue de GitHub: #%d. La pull request debe cerrarla con «Closes #%d».\n", *t.Number, *t.Number)
	} else if n != nil {
		issue = fmt.Sprint(*n)
		fmt.Fprintf(&b, "\nIssue de GitHub: #%d.\n", *n)
	}
	plans, _ := a.Store.Plans().List(ctx, data.Filter{Fields: map[string]any{"task_id": t.ID}})
	var accepted *data.Plan
	for i := range plans {
		if plans[i].AcceptedAt != nil && (accepted == nil || plans[i].Version > accepted.Version) {
			accepted = &plans[i]
		}
	}
	if accepted != nil {
		fmt.Fprintf(&b, "\nPlan aceptado:\n\n%s\n", PlanMarkdown(*accepted))
	}
	if t.RepositoryID == nil {
		b.WriteString("\nCuando termines de implementar y verificar los cambios, marca la tarea como lista para validar con save_task(id, stage: \"validating\").\n")
	} else {
		b.WriteString("\nPor defecto crea la pull request en modo draft (draft: true) y ve subiendo los cambios ahí; no la marques como ready sin confirmación del usuario. Cuando termines de implementar y verificar los cambios, marca la tarea como lista para validar con save_task(id, stage: \"validating\").\n")
	}
	return AutoMessage("implement", map[string]string{"task": t.ID, "title": t.Title, "branch": t.Branch, "issue": issue}, b.String(), "")
}
