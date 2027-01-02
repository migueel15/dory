package mcp

import (
	"context"
	"regexp"
	"strconv"
	"strings"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/automation"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/github"
	"github.com/migueel15/dory/internal/mcp/toolindex"
)

var closingIssueRe = regexp.MustCompile(`(?i)\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(?:([a-z0-9_.-]+/[a-z0-9_.-]+))?#(\d+)\b`)
var pullURLRe = regexp.MustCompile(`(?i)^(?:https?://)?(?:www\.)?github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/pull/(\d+)(?:[/?#].*)?$`)

type pullTarget struct {
	Repo     data.Repository
	RepoName string
	Number   int64
	Branch   string
}

func parsePullURL(raw string) (string, int64, error) {
	m := pullURLRe.FindStringSubmatch(strings.TrimSpace(raw))
	if m == nil {
		return "", 0, apperr.New(apperr.Invalid, "url must be a GitHub pull request URL")
	}
	n, err := strconv.ParseInt(m[3], 10, 64)
	if err != nil || n <= 0 {
		return "", 0, apperr.New(apperr.Invalid, "url must be a GitHub pull request URL")
	}
	return m[1] + "/" + m[2], n, nil
}

func pullWatchActor(ctx context.Context, s *Deps) (automation.Actor, error) {
	if s.Automations == nil {
		return automation.Actor{}, apperr.New(apperr.Unavailable, "automations are not available on this node")
	}
	if thread := auth.AgentThread(ctx); thread != "" {
		return s.Automations.Agent(ctx, thread)
	}
	return automation.Actor{}, nil
}

func inferPullNumber(ctx context.Context, s *Deps, store *data.Store, thID, repoID, repoName, branch string) int64 {
	if thID != "" {
		if list, err := store.ThreadPulls().ListByThread(ctx, thID); err == nil {
			var fallback int64
			for _, tp := range list {
				if tp.RepositoryID != repoID {
					continue
				}
				if branch == "" || tp.Branch == branch {
					return tp.Number
				}
				if fallback == 0 {
					fallback = tp.Number
				}
			}
			if branch == "" && fallback > 0 {
				return fallback
			}
		}
	}
	if branch != "" && s.GitHub != nil && s.GitHub.Configured(ctx) {
		if status, err := s.GitHub.PullState(ctx, repoName, nil, branch); err == nil && status.Number > 0 {
			return int64(status.Number)
		}
	}
	return 0
}

func resolvePullTarget(ctx context.Context, s *Deps, store *data.Store, thID, repoArg string, number int64, urlArg, branchArg string) (pullTarget, error) {
	if raw := strings.TrimSpace(urlArg); raw != "" {
		repoName, n, err := parsePullURL(raw)
		if err != nil {
			return pullTarget{}, err
		}
		if strings.TrimSpace(repoArg) != "" {
			// The URL is authoritative, but a contradictory explicit repo is an error.
			if repo, name, err := resolveRepo(ctx, store, repoArg, thID); err == nil && !strings.EqualFold(name, repoName) {
				_ = repo
				return pullTarget{}, apperr.New(apperr.Invalid, "url does not match repo")
			}
		}
		repoArg, number = repoName, n
	}
	repo, repoName, err := resolveRepo(ctx, store, repoArg, thID)
	if err != nil {
		return pullTarget{}, err
	}
	branch := strings.TrimSpace(branchArg)
	if branch == "" && thID != "" {
		if th, err := store.Threads().Get(ctx, thID); err == nil {
			branch = th.Branch
		}
	}
	if number <= 0 {
		number = inferPullNumber(ctx, s, store, thID, repo.ID, repoName, branch)
	}
	if number <= 0 {
		return pullTarget{}, apperr.New(apperr.Invalid, "number is required when the pull request cannot be inferred from the branch")
	}
	return pullTarget{Repo: repo, RepoName: repoName, Number: number, Branch: branch}, nil
}

func watchPull(ctx context.Context, s *Deps, thID string, target pullTarget) (automation.Automation, error) {
	if s.Automations == nil {
		return automation.Automation{}, apperr.New(apperr.Unavailable, "automations are not available on this node")
	}
	actor, err := pullWatchActor(ctx, s)
	if err != nil {
		return automation.Automation{}, err
	}
	a, created, err := s.Automations.WatchPull(ctx, actor, thID, target.RepoName, int(target.Number))
	if err != nil {
		return automation.Automation{}, err
	}
	if created {
		if _, err := connectGitHubWebhook(ctx, s, actor, target.RepoName); err != nil {
			return a, err
		}
	}
	if _, err := s.Store.ThreadPulls().Link(ctx, thID, target.Repo.ID, target.Number, target.Branch, "mcp"); err != nil {
		return a, err
	}
	if s.Notify != nil {
		s.Notify("board", "", nil)
	}
	return a, nil
}

// parseClosingIssues extracts unique issue numbers referenced by GitHub closing
// keywords (Closes/Fixes/Resolves #N or owner/repo#N) for repoName.
func parseClosingIssues(body, repoName string) []int64 {
	matches := closingIssueRe.FindAllStringSubmatch(body, -1)
	if len(matches) == 0 {
		return nil
	}
	seen := make(map[int64]bool, len(matches))
	out := make([]int64, 0, len(matches))
	for _, m := range matches {
		if m[1] != "" && !strings.EqualFold(m[1], repoName) {
			continue
		}
		n, err := strconv.ParseInt(m[2], 10, 64)
		if err != nil || n <= 0 || seen[n] {
			continue
		}
		seen[n] = true
		out = append(out, n)
	}
	return out
}

func autoLinkClosingIssue(ctx context.Context, s *Deps, thID string, repo data.Repository, repoName string, prNumber int64, prTitle, prBody string) {
	nums := parseClosingIssues(prBody, repoName)
	if len(nums) == 0 {
		return
	}
	issueNum := nums[0]
	store := s.Store
	th, err := store.Threads().Get(ctx, thID)
	if err != nil {
		return
	}
	if th.TaskID != nil && *th.TaskID != "" {
		cur, err := store.Tasks().Get(ctx, *th.TaskID)
		if err != nil {
			return
		}
		hasIssue := (cur.Number != nil && *cur.Number != 0) || (cur.IssueNumber != nil && *cur.IssueNumber != 0)
		if hasIssue {
			return
		}
		if s.Tasks != nil {
			if _, err := s.Tasks.Save(ctx, app.SaveInput{
				ID:           cur.ID,
				RepositoryID: repo.ID,
				IssueNumber:  issueNum,
				PRNumber:     prNumber,
			}); err == nil {
				return
			}
		}
		_, _ = store.Tasks().Patch(ctx, cur.ID, data.Fields{
			"repository_id": repo.ID,
			"issue_number":  issueNum,
			"pr_number":     prNumber,
		})
		return
	}
	// Thread has no task: reuse existing GitHub task for this issue, adopt from cache/GitHub,
	// or create a task directly with issue_number and pr_number in one transaction.
	if held, err := store.Tasks().ListAll(ctx, data.Filter{Fields: map[string]any{"source": "github", "repository_id": repo.ID, "number": issueNum}}); err == nil && len(held) > 0 {
		t := held[0]
		_, _ = store.LinkThread(ctx, thID, t.ID, false)
		if t.PRNumber == nil {
			_, _ = store.Tasks().Patch(ctx, t.ID, data.Fields{"pr_number": prNumber})
		}
		return
	}
	if s.Tasks != nil {
		if adopted, err := s.Tasks.AdoptIssue(ctx, repo.ID, issueNum); err == nil {
			_, _ = store.LinkThread(ctx, thID, adopted.ID, false)
			if adopted.PRNumber == nil {
				_, _ = store.Tasks().Patch(ctx, adopted.ID, data.Fields{"pr_number": prNumber})
			}
			return
		}
	}
	title := strings.TrimSpace(prTitle)
	if title == "" {
		title = "Issue #" + strconv.FormatInt(issueNum, 10)
	}
	_, _ = store.EnsureThreadTaskWith(ctx, thID, data.EnsureTaskInput{
		Title:        title,
		RepositoryID: repo.ID,
		IssueNumber:  issueNum,
		PRNumber:     prNumber,
	})
}

func resolveRepo(ctx context.Context, store *data.Store, repoArg, thID string) (data.Repository, string, error) {
	repos, err := store.Repositories().ListAll(ctx, data.Filter{})
	if err != nil {
		return data.Repository{}, "", err
	}
	if repoArg != "" {
		for _, r := range repos {
			if r.ID == repoArg {
				name, _ := github.ParseRemote(r.RemoteURL)
				return r, name, nil
			}
			if name, ok := github.ParseRemote(r.RemoteURL); ok && strings.EqualFold(name, repoArg) {
				return r, name, nil
			}
		}
		return data.Repository{}, "", data.ErrNotFound.Msgf("repository not found: %s", repoArg)
	}
	if thID != "" {
		if th, err := store.Threads().Get(ctx, thID); err == nil && th.ProjectID != nil {
			for _, r := range repos {
				if r.ProjectID == *th.ProjectID {
					name, _ := github.ParseRemote(r.RemoteURL)
					return r, name, nil
				}
			}
		}
	}
	return data.Repository{}, "", apperr.New(apperr.Invalid, "repo is required when it cannot be inferred from the thread")
}

func addPullTools(ts *toolset, s *Deps) {
	ts.group("pulls", toolindex.ScopeCode)
	store := s.Store

	add(ts, "create_issue", "Create a GitHub issue and link it to the current thread's task (promoting an internal task or creating a GitHub task atomically).", func(ctx context.Context, in struct {
		Title      string   `json:"title" jsonschema:"Issue title"`
		Body       string   `json:"body,omitempty" jsonschema:"Issue description"`
		Repo       string   `json:"repo,omitempty" jsonschema:"owner/repo; inferred from thread project if omitted"`
		Labels     []string `json:"labels,omitempty" jsonschema:"Labels to apply to the issue"`
		LinkThread *bool    `json:"link_thread,omitempty" jsonschema:"Link the issue task to the current thread (default true)"`
	}) (any, error) {
		if s.GitHub == nil {
			return nil, github.ErrUnconfigured
		}
		if strings.TrimSpace(in.Title) == "" {
			return nil, apperr.New(apperr.Invalid, "title is required")
		}
		thID, _ := threadID(ctx, "")
		repo, repoName, err := resolveRepo(ctx, store, in.Repo, thID)
		if err != nil {
			return nil, err
		}
		iss, body, err := s.GitHub.CreateIssue(ctx, repoName, github.IssueCreateInput{
			Title:  in.Title,
			Body:   in.Body,
			Labels: in.Labels,
		})
		if err != nil {
			return nil, err
		}
		_ = app.UpsertExternalTaskCache(ctx, store.LocalDB(), repo.ID, repoName, iss, body)
		ref := data.ExternalRef{
			Source:       "github",
			ExternalID:   iss.NodeID,
			ProjectID:    &repo.ProjectID,
			RepositoryID: repo.ID,
			Number:       int64(iss.Number),
			Title:        iss.Title,
			Description:  body,
		}
		link := true
		if in.LinkThread != nil {
			link = *in.LinkThread
		}
		var taskID string
		if link && thID != "" {
			th, thErr := store.Threads().Get(ctx, thID)
			if thErr == nil && th.TaskID != nil && *th.TaskID != "" {
				cur, curErr := store.Tasks().Get(ctx, *th.TaskID)
				if curErr == nil && cur.Source == "internal" && cur.IssueNumber == nil && cur.Number == nil {
					if attached, err := store.AttachExternal(ctx, cur.ID, ref); err == nil {
						taskID = attached.ID
					}
				}
			}
			if taskID == "" {
				adopted, err := store.AdoptTask(ctx, ref)
				if err != nil {
					return nil, err
				}
				taskID = adopted.ID
				if thErr == nil && (th.TaskID == nil || *th.TaskID == "") {
					_, _ = store.LinkThread(ctx, thID, taskID, false)
				}
			}
		} else {
			adopted, err := store.AdoptTask(ctx, ref)
			if err != nil {
				return nil, err
			}
			taskID = adopted.ID
		}
		if s.Notify != nil {
			s.Notify("board", "", nil)
		}
		return map[string]any{
			"number":  iss.Number,
			"url":     iss.URL,
			"repo":    repoName,
			"task_id": taskID,
		}, nil
	})

	add(ts, "list_pulls", "List pull requests linked to the current thread (or all thread_pulls).", func(ctx context.Context, in struct {
		ThreadID string `json:"thread_id,omitempty"`
	}) (any, error) {
		thID, _ := threadID(ctx, in.ThreadID)
		if thID != "" {
			return store.ThreadPulls().ListByThread(ctx, thID)
		}
		return store.ThreadPulls().ListAll(ctx, data.Filter{})
	})

	add(ts, "get_pull", "Get pull request checks and status from GitHub.", func(ctx context.Context, in struct {
		Repo   string `json:"repo,omitempty"`
		Number int    `json:"number"`
	}) (any, error) {
		if s.GitHub == nil {
			return nil, github.ErrUnconfigured
		}
		thID, _ := threadID(ctx, "")
		_, repoName, err := resolveRepo(ctx, store, in.Repo, thID)
		if err != nil {
			return nil, err
		}
		checks, err := s.GitHub.PullChecks(ctx, repoName, in.Number)
		if err != nil {
			return nil, err
		}
		return map[string]any{"repo": repoName, "number": in.Number, "checks": checks}, nil
	})

	add(ts, "create_pull", "Create a GitHub pull request and link it to the current thread.", func(ctx context.Context, in struct {
		Repo  string `json:"repo,omitempty" jsonschema:"owner/repo; inferred from thread project if omitted"`
		Title string `json:"title"`
		Body  string `json:"body,omitempty"`
		Head  string `json:"head,omitempty" jsonschema:"Head branch; inferred from thread branch if omitted"`
		Base  string `json:"base,omitempty" jsonschema:"Base branch; inferred from repository default branch if omitted"`
		Draft bool   `json:"draft,omitempty"`
	}) (any, error) {
		if s.GitHub == nil {
			return nil, github.ErrUnconfigured
		}
		thID, _ := threadID(ctx, "")
		repo, repoName, err := resolveRepo(ctx, store, in.Repo, thID)
		if err != nil {
			return nil, err
		}
		head := in.Head
		if head == "" && thID != "" {
			if th, err := store.Threads().Get(ctx, thID); err == nil {
				head = th.Branch
			}
		}
		base := in.Base
		if base == "" {
			base = repo.DefaultBranch
		}
		if base == "" {
			base = "main"
		}
		pr, err := s.GitHub.CreatePull(ctx, repoName, github.PullCreateInput{
			Title: in.Title,
			Body:  in.Body,
			Head:  head,
			Base:  base,
			Draft: in.Draft,
		})
		if err != nil {
			return nil, err
		}
		if thID != "" {
			_, _ = store.ThreadPulls().Link(ctx, thID, repo.ID, int64(pr.Number), head, "mcp")
			autoLinkClosingIssue(ctx, s, thID, repo, repoName, int64(pr.Number), in.Title, in.Body)
		}
		if s.Tasks != nil {
			state := "open"
			if in.Draft {
				state = "draft"
			}
			_ = s.Tasks.RecordPullState(ctx, repoName, pr.Number, state)
		}
		if s.Notify != nil {
			s.Notify("board", "", nil)
		}
		return pr, nil
	})

	add(ts, "link_pull", "Link an existing pull request to a thread (this one by default). Accepts its number, GitHub URL or detects it from the current branch.", func(ctx context.Context, in struct {
		ThreadID string `json:"thread_id,omitempty"`
		Repo     string `json:"repo,omitempty"`
		Number   int64  `json:"number,omitempty" jsonschema:"Pull request number; inferred from url or the current branch when omitted"`
		URL      string `json:"url,omitempty" jsonschema:"GitHub pull request URL; infers repo and number"`
		Branch   string `json:"branch,omitempty"`
	}) (any, error) {
		thID, err := threadID(ctx, in.ThreadID)
		if err != nil {
			return nil, err
		}
		target, err := resolvePullTarget(ctx, s, store, thID, in.Repo, in.Number, in.URL, in.Branch)
		if err != nil {
			return nil, err
		}
		tp, err := store.ThreadPulls().Link(ctx, thID, target.Repo.ID, target.Number, target.Branch, "mcp")
		if err != nil {
			return nil, err
		}
		if s.WatchPullsOnLink != nil && s.WatchPullsOnLink() && s.Automations != nil {
			if _, err := watchPull(ctx, s, thID, target); err != nil {
				return nil, err
			}
		}
		if s.Notify != nil {
			s.Notify("board", "", nil)
		}
		return tp, nil
	})

	add(ts, "watch_pull", "Watch a GitHub pull request in this thread: links it if needed and wakes the thread on CI, reviews, comments, updates, ready, merge or close. Idempotent.", func(ctx context.Context, in struct {
		ThreadID string `json:"thread_id,omitempty"`
		Repo     string `json:"repo,omitempty" jsonschema:"owner/repo; inferred from thread project if omitted"`
		Number   int64  `json:"number,omitempty" jsonschema:"Pull request number; inferred from url or the current branch when omitted"`
		URL      string `json:"url,omitempty" jsonschema:"GitHub pull request URL; infers repo and number"`
		Branch   string `json:"branch,omitempty" jsonschema:"Head branch used to detect the pull request when number is omitted"`
	}) (any, error) {
		thID, err := threadID(ctx, in.ThreadID)
		if err != nil {
			return nil, err
		}
		target, err := resolvePullTarget(ctx, s, store, thID, in.Repo, in.Number, in.URL, in.Branch)
		if err != nil {
			return nil, err
		}
		return watchPull(ctx, s, thID, target)
	})

	add(ts, "unwatch_pull", "Stop watching a GitHub pull request in this thread. Deletes only watch automations for that PR; custom automations and the PR link stay.", func(ctx context.Context, in struct {
		ThreadID string `json:"thread_id,omitempty"`
		Repo     string `json:"repo,omitempty" jsonschema:"owner/repo; inferred from thread project if omitted"`
		Number   int64  `json:"number,omitempty" jsonschema:"Pull request number; inferred from url or the current branch when omitted"`
		URL      string `json:"url,omitempty" jsonschema:"GitHub pull request URL; infers repo and number"`
		Branch   string `json:"branch,omitempty" jsonschema:"Head branch used to detect the pull request when number is omitted"`
	}) (any, error) {
		thID, err := threadID(ctx, in.ThreadID)
		if err != nil {
			return nil, err
		}
		target, err := resolvePullTarget(ctx, s, store, thID, in.Repo, in.Number, in.URL, in.Branch)
		if err != nil {
			return nil, err
		}
		actor, err := pullWatchActor(ctx, s)
		if err != nil {
			return nil, err
		}
		removed, err := s.Automations.UnwatchPull(ctx, actor, thID, target.RepoName, int(target.Number))
		if err != nil {
			return nil, err
		}
		if len(removed) > 0 && s.Notify != nil {
			s.Notify("board", "", nil)
		}
		return map[string]any{"unwatched": true, "removed": removed, "count": len(removed)}, nil
	})

	add(ts, "unlink_pull", "Unlink a pull request from a thread (this one by default).", func(ctx context.Context, in struct {
		ThreadID string `json:"thread_id,omitempty"`
		Repo     string `json:"repo,omitempty"`
		Number   int64  `json:"number"`
	}) (any, error) {
		thID, err := threadID(ctx, in.ThreadID)
		if err != nil {
			return nil, err
		}
		repo, _, err := resolveRepo(ctx, store, in.Repo, thID)
		if err != nil {
			return nil, err
		}
		if err := store.ThreadPulls().Unlink(ctx, thID, repo.ID, in.Number); err != nil {
			return nil, err
		}
		if s.Notify != nil {
			s.Notify("board", "", nil)
		}
		return map[string]any{"unlinked": true}, nil
	})

	add(ts, "update_pull", "Update a GitHub pull request's title, body, draft state, assignees or reviewers.", func(ctx context.Context, in struct {
		Repo      string    `json:"repo,omitempty"`
		Number    int       `json:"number"`
		Title     *string   `json:"title,omitempty"`
		Body      *string   `json:"body,omitempty"`
		State     *string   `json:"state,omitempty"`
		Draft     *bool     `json:"draft,omitempty"`
		Assignees *[]string `json:"assignees,omitempty"`
		Reviewers *[]string `json:"reviewers,omitempty"`
	}) (any, error) {
		if s.GitHub == nil {
			return nil, github.ErrUnconfigured
		}
		thID, _ := threadID(ctx, "")
		_, repoName, err := resolveRepo(ctx, store, in.Repo, thID)
		if err != nil {
			return nil, err
		}
		pr, err := s.GitHub.UpdatePull(ctx, repoName, in.Number, github.PullUpdateInput{
			Title:     in.Title,
			Body:      in.Body,
			State:     in.State,
			Draft:     in.Draft,
			Assignees: in.Assignees,
			Reviewers: in.Reviewers,
		})
		if err != nil {
			return nil, err
		}
		if s.Tasks != nil && in.Draft != nil {
			if *in.Draft {
				_ = s.Tasks.RecordPullState(ctx, repoName, in.Number, "draft")
			} else {
				_ = s.Tasks.RecordPullState(ctx, repoName, in.Number, "open")
				s.Tasks.ClearValidatingForPull(ctx, repoName, in.Number)
			}
		}
		if s.Notify != nil {
			s.Notify("board", "", nil)
		}
		return pr, nil
	})

	add(ts, "review_pull", "Submit a review on a GitHub pull request. Rejects APPROVE and REQUEST_CHANGES on your own PRs.", func(ctx context.Context, in struct {
		Repo     string                      `json:"repo,omitempty"`
		Number   int                         `json:"number"`
		Event    string                      `json:"event" jsonschema:"APPROVE, REQUEST_CHANGES or COMMENT"`
		Body     string                      `json:"body,omitempty"`
		Comments []github.ReviewCommentInput `json:"comments,omitempty"`
	}) (any, error) {
		if s.GitHub == nil {
			return nil, github.ErrUnconfigured
		}
		thID, _ := threadID(ctx, "")
		_, repoName, err := resolveRepo(ctx, store, in.Repo, thID)
		if err != nil {
			return nil, err
		}
		if err := s.GitHub.ReviewPull(ctx, repoName, in.Number, github.PullReviewInput{
			Event:    in.Event,
			Body:     in.Body,
			Comments: in.Comments,
		}); err != nil {
			return nil, err
		}
		if s.Notify != nil {
			s.Notify("board", "", nil)
		}
		return map[string]any{"reviewed": true}, nil
	})

	add(ts, "merge_pull", "Merge a GitHub pull request.", func(ctx context.Context, in struct {
		Repo         string `json:"repo,omitempty"`
		Number       int    `json:"number"`
		Method       string `json:"method,omitempty" jsonschema:"merge, squash or rebase"`
		CommitTitle  string `json:"commit_title,omitempty"`
		DeleteBranch bool   `json:"delete_branch,omitempty"`
	}) (any, error) {
		if s.GitHub == nil {
			return nil, github.ErrUnconfigured
		}
		thID, _ := threadID(ctx, "")
		_, repoName, err := resolveRepo(ctx, store, in.Repo, thID)
		if err != nil {
			return nil, err
		}
		if err := s.GitHub.MergePull(ctx, repoName, in.Number, github.PullMergeInput{
			Method:       in.Method,
			CommitTitle:  in.CommitTitle,
			DeleteBranch: in.DeleteBranch,
		}); err != nil {
			return nil, err
		}
		if s.Tasks != nil {
			_ = s.Tasks.RecordPullState(ctx, repoName, in.Number, "merged")
			s.Tasks.FinishSoon(ctx)
		}
		if s.Notify != nil {
			s.Notify("board", "", nil)
		}
		return map[string]any{"merged": true}, nil
	})
}
