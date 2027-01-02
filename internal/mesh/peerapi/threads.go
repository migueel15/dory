// Package peerapi defines request and response types shared by the mesh client and API.
package peerapi

import "github.com/migueel15/dory/internal/data"

// ClientFailure intentionally excludes message text, URLs and stack traces.
type ClientFailure struct {
	At        int64 `json:"at_ms"`
	Line      int   `json:"line,omitempty"`
	Column    int   `json:"column,omitempty"`
	Rejection bool  `json:"unhandled_rejection,omitempty"`
}

type ClientSnapshot struct {
	Window   string          `json:"window"`
	Failures []ClientFailure `json:"failures,omitempty"`
}

type CreateThreadRequest struct {
	CaptureClient *ClientSnapshot `json:"capture_client,omitempty"`
	// ThreadID is an UUID the client reserves: repeating the request returns
	// the thread already created.
	ThreadID     string       `json:"thread_id,omitempty"`
	ProjectID    *string      `json:"project_id"`
	TaskID       *string      `json:"task_id"`
	ParentID     *string      `json:"parent_id"`
	OriginID     *string      `json:"origin_id"`
	RepositoryID string       `json:"repository_id"`
	Provider     string       `json:"provider"`
	Model        string       `json:"model"`
	Effort       string       `json:"effort"`
	RuntimeMode  string       `json:"runtime_mode"`
	Mode         string       `json:"mode,omitempty"`
	Title        string       `json:"title"`
	Kind         string       `json:"kind,omitempty"`
	Text         string       `json:"text"`
	DeferStart   bool         `json:"defer_start,omitempty"`
	Worktree     *bool        `json:"worktree,omitempty"`
	SkipSync     bool         `json:"skip_sync,omitempty"`
	Branch       string       `json:"branch"`
	BaseBranch   string       `json:"base_branch"`
	WorktreePath string       `json:"worktree_path"`
	Inherit      *data.Thread `json:"inherit,omitempty"`
	Captain      bool         `json:"captain,omitempty"`
	CaptainID    *string      `json:"captain_id,omitempty"`
}

type CreateThreadResponse struct {
	ThreadID string       `json:"thread_id"`
	Thread   *data.Thread `json:"thread,omitempty"`
}

type SendMessageRequest struct {
	CaptureClient *ClientSnapshot `json:"capture_client,omitempty"`
	Text          string          `json:"text"`
	Files         []string        `json:"files"`
	// Kind optionally switches the thread kind (e.g. "plan" from the composer's plan button).
	Kind string `json:"kind,omitempty"`
	// SenderThreadID marks a message an agent of that thread wrote.
	SenderThreadID string `json:"sender_thread_id"`
	// Steer stops a running turn for this message instead of queueing it.
	Steer bool `json:"steer,omitempty"`
	// MessageID names the message so a retry of the same request is not sent twice.
	MessageID string `json:"message_id,omitempty"`
}
