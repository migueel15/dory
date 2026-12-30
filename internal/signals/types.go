// Package signals turns what happens outside Dory (GitHub, CI, webhooks) into
// normalized events for the automations (ADR-070). The same fact has the same
// ID whether it arrives through the relay or by polling.
package signals

import (
	"context"
	"slices"
	"time"
)

const (
	SourceGitHub   = "github"
	SourceWebhook  = "webhook"
	SourceSchedule = "schedule"

	ViaRelay = "relay"
	ViaPoll  = "poll"
	ViaLocal = "local"
)

const (
	// CIFinished: every check of the current head of a pull request, or of a
	// branch, has ended. Always confirmed against the GitHub API.
	CIFinished       = "ci.finished"
	WorkflowFinished = "workflow.finished"
	JobFinished      = "job.finished"
	CheckFinished    = "check.finished"
	StatusChanged    = "status.changed"
	Push             = "push"
	PullOpened       = "pull.opened"
	PullUpdated      = "pull.updated" // new commits
	PullReady        = "pull.ready"
	PullClosed       = "pull.closed"
	PullMerged       = "pull.merged"
	PullLabeled      = "pull.labeled"
	ReviewSubmitted  = "review.submitted" // Result: approved, changes_requested, commented
	CommentCreated   = "comment.created"
	IssueOpened      = "issue.opened"
	IssueClosed      = "issue.closed"
	IssueReopened    = "issue.reopened"
	IssueLabeled     = "issue.labeled"
	WebhookReceived  = "webhook.received"
	ScheduleDue      = "schedule.due"
)

// Results of a CI event.
const (
	Success   = "success"
	Failure   = "failure"
	Cancelled = "cancelled"
)

type Failed struct {
	Name     string `json:"name"`
	Workflow string `json:"workflow,omitempty"`
	URL      string `json:"url,omitempty"`
}

// Event is untrusted external data: it can match conditions, never choose
// instructions, permissions, nodes or tools.
type Event struct {
	ID         string         `json:"id"` // identity of the fact, for deduplication
	Source     string         `json:"source"`
	Type       string         `json:"type"`
	Via        string         `json:"via"`
	Repo       string         `json:"repo,omitempty"` // owner/name, lower case
	Number     int            `json:"number,omitempty"`
	Branch     string         `json:"branch,omitempty"`
	SHA        string         `json:"sha,omitempty"`
	Workflow   string         `json:"workflow,omitempty"`
	Result     string         `json:"result,omitempty"`
	Actor      string         `json:"actor,omitempty"`
	Label      string         `json:"label,omitempty"`
	Title      string         `json:"title,omitempty"`
	Text       string         `json:"text,omitempty"` // bounded excerpt
	URL        string         `json:"url,omitempty"`
	Failed     []Failed       `json:"failed,omitempty"`
	WebhookID  string         `json:"webhook_id,omitempty"`
	Payload    map[string]any `json:"payload,omitempty"` // generic webhooks
	Test       bool           `json:"test,omitempty"`
	OccurredAt time.Time      `json:"occurred_at"`
	// Membership is needed only for matching, before the event is stored.
	workflows []string
}

// IncludesWorkflow also matches a member of an aggregate CI result.
func (e Event) IncludesWorkflow(name string) bool {
	return e.Workflow == name || slices.Contains(e.workflows, name)
}

// Interest is what the active automations of this node wait for.
type Interest struct {
	Repo      string
	Types     []string
	Number    int
	Branch    string
	WebhookID string
	Since     time.Time
}

// Sink stores an event before returning. Repeating an ID is harmless.
type Sink func(ctx context.Context, e Event) error

// RepoStatus tells how a repository is followed.
type RepoStatus struct {
	Repo       string     `json:"repo"`
	WebhookID  string     `json:"webhook_id,omitempty"`
	Hook       string     `json:"hook"` // none, active, manual, failed
	Mode       string     `json:"mode"` // relay, poll
	Error      string     `json:"error,omitempty"`
	LastSyncAt *time.Time `json:"last_sync_at,omitempty"`
}

// ConnectResult: when Dory cannot create the hook, the user pastes the URL and
// secret in GitHub. The secret is returned once.
type ConnectResult struct {
	Status RepoStatus `json:"status"`
	URL    string     `json:"url,omitempty"`
	Secret string     `json:"secret,omitempty"`
	Events []string   `json:"events,omitempty"`
}
