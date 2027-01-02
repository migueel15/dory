// Package automation runs the rules the user defines: when an event matches,
// notify, resume a thread or create another (ADR-070).
package automation

import (
	"time"

	"github.com/migueel15/dory/internal/signals"
)

const (
	StatusActive   = "active"
	StatusPaused   = "paused"
	StatusFinished = "finished"

	ActionNotify    = "notify"
	ActionThread    = "thread"
	ActionNewThread = "new_thread"
)

// Run states.
const (
	RunQueued    = "queued"
	RunGrouping  = "grouping" // collecting events of the same window
	RunWaiting   = "waiting"  // no suitable node or thread yet
	RunDone      = "done"
	RunFailed    = "failed"
	RunCancelled = "cancelled"
	RunExpired   = "expired"
)

// Filter compares a field of a generic JSON payload, by dotted path.
type Filter struct {
	Path  string `json:"path"`
	Op    string `json:"op"` // eq, neq, contains, exists, gt, lt
	Value any    `json:"value,omitempty"`
}

// Schedule uses exactly one of its forms.
type Schedule struct {
	At           *time.Time `json:"at,omitempty"`
	EveryMinutes int        `json:"every_minutes,omitempty"`
	Daily        string     `json:"daily,omitempty"`     // HH:MM
	Weekdays     []int      `json:"weekdays,omitempty"`  // with daily; 0 is Sunday
	Interval     int        `json:"interval,omitempty"`  // repeat every N days/weeks/months (default 1)
	MonthDay     int        `json:"month_day,omitempty"` // 1..31 with daily (clamped to month length)
	Timezone     string     `json:"timezone,omitempty"`
}

// Trigger conditions are combined with AND; an empty one matches anything.
type Trigger struct {
	Source    string    `json:"source"`
	Types     []string  `json:"types,omitempty"`
	Repo      string    `json:"repo,omitempty"`
	Number    int       `json:"number,omitempty"`
	Branch    string    `json:"branch,omitempty"`
	Workflow  string    `json:"workflow,omitempty"`
	SHA       string    `json:"sha,omitempty"`
	Results   []string  `json:"results,omitempty"`
	Labels    []string  `json:"labels,omitempty"`
	Actors    []string  `json:"actors,omitempty"`
	WebhookID string    `json:"webhook_id,omitempty"`
	Filters   []Filter  `json:"filters,omitempty"`
	Schedule  *Schedule `json:"schedule,omitempty"`
	// Watch marks a PR watch subscription managed by watch_pull/unwatch_pull.
	Watch bool `json:"watch,omitempty"`
}

type NewThread struct {
	ProjectID   string   `json:"project_id,omitempty" jsonschema:"Optional project ID. Omit for a normal code thread without a project."`
	Provider    string   `json:"provider,omitempty"`
	Model       string   `json:"model,omitempty"`
	Effort      string   `json:"effort,omitempty"`
	Mode        string   `json:"mode,omitempty" jsonschema:"Thread mode: omit or 'code' for a normal thread (with or without a project); use 'chat' only when the user explicitly asks for a chat-only thread without tools or workspace."`
	RuntimeMode string   `json:"runtime_mode,omitempty"`
	Title       string   `json:"title,omitempty"`
	Worktree    *bool    `json:"worktree,omitempty"`
	Nodes       []string `json:"nodes,omitempty"` // in order of preference
	ReuseThread bool     `json:"reuse_thread,omitempty"`
	GroupID     string   `json:"group_id,omitempty"`
}

// Action runs when the result of the event is in Results (empty: always).
type Action struct {
	ID            string     `json:"id,omitempty" jsonschema:"Keep this action ID on update, including when reordering."`
	BoundThreadID string     `json:"bound_thread_id,omitempty" jsonschema:"Read only. Current reusable thread."`
	Deleted       bool       `json:"deleted,omitempty" jsonschema:"Read only. Fixed destination was deleted."`
	Kind          string     `json:"kind"`
	Results       []string   `json:"results,omitempty"`
	Instructions  string     `json:"instructions,omitempty"`
	ThreadID      string     `json:"thread_id,omitempty"`
	FreshSession  bool       `json:"fresh_session,omitempty"` // clear thread context before sending
	NewThread     *NewThread `json:"new_thread,omitempty"`
	Finish        bool       `json:"finish,omitempty"` // finish the automation afterwards
}

type Limits struct {
	MaxRuns         int        `json:"max_runs,omitempty"` // 0: no limit
	ExpiresAt       *time.Time `json:"expires_at,omitempty"`
	CooldownSeconds int        `json:"cooldown_seconds,omitempty"`
	GroupSeconds    int        `json:"group_seconds,omitempty"` // join events of this window in one run
	WaitHours       int        `json:"wait_hours,omitempty"`    // give up waiting for a destination; default 24
}

// Automation is replicated. Only NodeID evaluates it: the owner of the thread
// for a subscription, the node the user chooses otherwise.
type Automation struct {
	ID           string     `json:"id"`
	Name         string     `json:"name"`
	ThreadID     string     `json:"thread_id,omitempty"` // subscription of this thread
	NodeID       string     `json:"node_id"`
	Status       string     `json:"status"`
	StatusReason string     `json:"status_reason,omitempty"`
	Trigger      Trigger    `json:"trigger"`
	Actions      []Action   `json:"actions"`
	Limits       Limits     `json:"limits"`
	CreatedBy    string     `json:"created_by"` // user, agent
	CreatedIn    string     `json:"created_in,omitempty"`
	Runs         int        `json:"runs"`
	LastRunAt    *time.Time `json:"last_run_at,omitempty"`
	// ActivatedAt is the last creation, reactivation or trigger change: earlier
	// facts are ignored.
	ActivatedAt *time.Time `json:"activated_at,omitempty"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
}

// View adds what the reader needs to understand it.
type View struct {
	Automation
	ThreadTitle string     `json:"thread_title,omitempty"`
	NodeName    string     `json:"node_name,omitempty"`
	NodeOnline  bool       `json:"node_online"`
	Delivery    string     `json:"delivery"` // relay, poll, local, unavailable
	Problem     string     `json:"problem,omitempty"`
	NextAt      *time.Time `json:"next_at,omitempty"`
}

type Run struct {
	ID           string          `json:"id"`
	AutomationID string          `json:"automation_id"`
	Status       string          `json:"status"`
	Reason       string          `json:"reason,omitempty"`
	Events       []signals.Event `json:"events"`
	ThreadID     string          `json:"thread_id,omitempty"` // resumed or created
	NodeID       string          `json:"node_id,omitempty"`
	Test         bool            `json:"test,omitempty"`
	CreatedAt    time.Time       `json:"created_at"`
	FinishedAt   *time.Time      `json:"finished_at,omitempty"`
}

// Input creates or replaces an automation.
type Input struct {
	Name     string   `json:"name"`
	ThreadID string   `json:"thread_id,omitempty"`
	NodeID   string   `json:"node_id,omitempty"`
	Trigger  Trigger  `json:"trigger"`
	Actions  []Action `json:"actions"`
	Limits   Limits   `json:"limits"`
}
