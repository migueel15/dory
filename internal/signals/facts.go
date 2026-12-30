package signals

import (
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Event IDs name the fact, never the delivery. The relay (webhook.go) and the
// polling (poll.go) build them only with the functions of this file.
//
//	issue.opened:<repo>:<n>
//	issue.closed:<repo>:<n>:<closed_at>
//	issue.reopened:<repo>:<n>:<at>
//	issue.labeled:<repo>:<n>:<label>:<at>
//	pull.opened:<repo>:<n>
//	pull.updated:<repo>:<n>:<head sha>
//	pull.ready:<repo>:<n>:<at>
//	pull.closed:<repo>:<n>:<closed_at>
//	pull.merged:<repo>:<n>
//	pull.labeled:<repo>:<n>:<label>:<at>
//	review:<repo>:<id>
//	comment:<repo>:<id>
//	review_comment:<repo>:<id>
//	push:<repo>:<ref>:<after>
//	workflow:<repo>:<run>:<attempt>
//	job:<repo>:<id>
//	check:<repo>:<id>
//	status:<repo>:<id>
//	ci:<repo>:<#n|@branch>:<sha>:<result>:<fingerprint of runs and attempts>
//	webhook:<delivery id>

const (
	maxTitle = 200
	maxText  = 1000
)

func clip(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

func factID(kind, repo string, parts ...any) string {
	out := kind + ":" + repo
	for _, p := range parts {
		switch v := p.(type) {
		case string:
			out += ":" + v
		case int:
			out += ":" + strconv.Itoa(v)
		case int64:
			out += ":" + strconv.FormatInt(v, 10)
		}
	}
	return out
}

func stamp(t time.Time) string { return t.UTC().Format(time.RFC3339) }

// The shapes below are shared by webhook bodies and REST answers.

type ghUser struct {
	Login string `json:"login"`
}

type ghLabel struct {
	Name string `json:"name"`
}

type ghRef struct {
	Ref string `json:"ref"`
	SHA string `json:"sha"`
}

// ghItem is an issue or a pull request.
type ghItem struct {
	Number      int        `json:"number"`
	Title       string     `json:"title"`
	Body        string     `json:"body"`
	State       string     `json:"state"`
	HTMLURL     string     `json:"html_url"`
	User        ghUser     `json:"user"`
	Head        ghRef      `json:"head"`
	Merged      bool       `json:"merged"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	ClosedAt    *time.Time `json:"closed_at"`
	MergedAt    *time.Time `json:"merged_at"`
	PullRequest *struct{}  `json:"pull_request"`
}

type ghComment struct {
	ID          int64     `json:"id"`
	Body        string    `json:"body"`
	HTMLURL     string    `json:"html_url"`
	IssueURL    string    `json:"issue_url"`
	PullURL     string    `json:"pull_request_url"`
	User        ghUser    `json:"user"`
	State       string    `json:"state"` // reviews
	CreatedAt   time.Time `json:"created_at"`
	SubmittedAt time.Time `json:"submitted_at"`
}

type ghRun struct {
	ID           int64     `json:"id"`
	Name         string    `json:"name"`
	Status       string    `json:"status"`
	Conclusion   string    `json:"conclusion"`
	HTMLURL      string    `json:"html_url"`
	HeadBranch   string    `json:"head_branch"`
	HeadSHA      string    `json:"head_sha"`
	RunAttempt   int       `json:"run_attempt"`
	CheckSuiteID int64     `json:"check_suite_id"`
	UpdatedAt    time.Time `json:"updated_at"`
	CompletedAt  time.Time `json:"completed_at"`
	Actor        ghUser    `json:"actor"`
	PullRequests []struct {
		Number int `json:"number"`
	} `json:"pull_requests"`
	// Jobs.
	WorkflowName string `json:"workflow_name"`
	// Check runs.
	CheckSuite struct {
		ID         int64  `json:"id"`
		HeadBranch string `json:"head_branch"`
	} `json:"check_suite"`
}

type ghSuite struct {
	ID         int64     `json:"id"`
	Status     string    `json:"status"`
	Conclusion string    `json:"conclusion"`
	HeadBranch string    `json:"head_branch"`
	HeadSHA    string    `json:"head_sha"`
	Runs       int       `json:"latest_check_runs_count"`
	UpdatedAt  time.Time `json:"updated_at"`
	App        struct {
		Slug string `json:"slug"`
		Name string `json:"name"`
	} `json:"app"`
	PullRequests []struct {
		Number int `json:"number"`
	} `json:"pull_requests"`
}

type ghStatus struct {
	ID          int64     `json:"id"`
	Context     string    `json:"context"`
	State       string    `json:"state"`
	Description string    `json:"description"`
	TargetURL   string    `json:"target_url"`
	UpdatedAt   time.Time `json:"updated_at"`
}

func base(typ, repo, id string, at time.Time) Event {
	return Event{ID: id, Source: SourceGitHub, Type: typ, Repo: repo, OccurredAt: at.UTC()}
}

// itemEvent describes an issue or pull request fact that happened at at.
func itemEvent(typ, repo string, it ghItem, label, actor string, at time.Time) Event {
	var id string
	switch typ {
	case IssueOpened, PullOpened, PullMerged:
		id = factID(typ, repo, it.Number)
	case PullUpdated:
		id = factID(typ, repo, it.Number, it.Head.SHA)
	case IssueLabeled, PullLabeled:
		id = factID(typ, repo, it.Number, label, stamp(at))
	default:
		id = factID(typ, repo, it.Number, stamp(at))
	}
	e := base(typ, repo, id, at)
	e.Number, e.Branch, e.SHA, e.Label, e.Actor = it.Number, it.Head.Ref, it.Head.SHA, label, actor
	e.Title, e.Text, e.URL = clip(it.Title, maxTitle), clip(it.Body, maxText), it.HTMLURL
	return e
}

func reviewEvent(repo string, number int, c ghComment) Event {
	e := base(ReviewSubmitted, repo, factID("review", repo, c.ID), c.SubmittedAt)
	e.Number, e.Result, e.Actor, e.Text, e.URL = number, strings.ToLower(c.State), c.User.Login, clip(c.Body, maxText), c.HTMLURL
	return e
}

func commentEvent(kind, repo string, number int, c ghComment) Event {
	e := base(CommentCreated, repo, factID(kind, repo, c.ID), c.CreatedAt)
	e.Number, e.Actor, e.Text, e.URL = number, c.User.Login, clip(c.Body, maxText), c.HTMLURL
	return e
}

func pushEvent(repo, branch, after string, at time.Time) Event {
	e := base(Push, repo, factID("push", repo, "refs/heads/"+branch, after), at)
	e.Branch, e.SHA = branch, after
	return e
}

func conclusion(c string) string {
	switch c {
	case "success", "neutral", "skipped":
		return Success
	case "cancelled":
		return Cancelled
	}
	return Failure
}

func runEvent(typ, repo string, r ghRun) Event {
	var id, workflow string
	at := r.CompletedAt
	switch typ {
	case WorkflowFinished:
		id, workflow, at = factID("workflow", repo, r.ID, max(r.RunAttempt, 1)), r.Name, r.UpdatedAt
	case JobFinished:
		id, workflow = factID("job", repo, r.ID), r.WorkflowName
	default:
		id = factID("check", repo, r.ID)
	}
	e := base(typ, repo, id, at)
	e.Branch, e.SHA, e.Workflow, e.Result = r.HeadBranch, r.HeadSHA, workflow, conclusion(r.Conclusion)
	if e.Branch == "" {
		e.Branch = r.CheckSuite.HeadBranch
	}
	if len(r.PullRequests) > 0 {
		e.Number = r.PullRequests[0].Number
	}
	e.Title, e.Actor, e.URL = clip(r.Name, maxTitle), r.Actor.Login, r.HTMLURL
	return e
}

func statusEvent(repo, sha, branch string, s ghStatus) Event {
	e := base(StatusChanged, repo, factID("status", repo, s.ID), s.UpdatedAt)
	e.SHA, e.Branch = sha, branch
	switch s.State {
	case "success":
		e.Result = Success
	case "failure", "error":
		e.Result = Failure
	}
	e.Title, e.Text, e.URL = clip(s.Context, maxTitle), clip(s.Description, maxText), s.TargetURL
	return e
}
