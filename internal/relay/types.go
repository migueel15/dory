// Package relay manages the personal relay of the mesh: a Worker in the
// user's Cloudflare account that receives webhooks and keeps them encrypted
// until the nodes collect them (ADR-069).
package relay

import "time"

// Protocol is the version spoken with the Worker.
const Protocol = 1

// Setup states, in order. A failed step keeps its state and fills Error.
const (
	SetupAuthorizing = "authorizing"
	SetupAccount     = "account" // the user must choose an account
	SetupDeploying   = "deploying"
	SetupDone        = "done"
	SetupFailed      = "failed"
)

const (
	ActionCreate = "create"
	ActionUpdate = "update"
	ActionDelete = "delete"
)

const (
	KindGitHub  = "github"
	KindGeneric = "generic"

	AuthGitHub = "github"
	AuthBearer = "bearer"
	AuthHMAC   = "hmac"
)

type Limits struct {
	RetentionHours    int  `json:"retention_hours"`
	PendingPerWebhook int  `json:"pending_per_webhook"`
	PendingTotal      int  `json:"pending_total"`
	MaxBytes          int  `json:"max_bytes"`
	RatePerMinute     int  `json:"rate_per_minute"`
	HistoryDays       int  `json:"history_days"`
	AutoHook          bool `json:"auto_hook,omitempty"`
}

func DefaultLimits() Limits {
	return Limits{RetentionHours: 24, PendingPerWebhook: 100, PendingTotal: 1000, MaxBytes: 1 << 20, RatePerMinute: 120, HistoryDays: 7}
}

type Account struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Setup is the operation in progress in the user's Cloudflare account.
type Setup struct {
	Action   string    `json:"action"`
	Node     string    `json:"node,omitempty"` // another node that runs it and becomes or stays the owner
	State    string    `json:"state"`
	Step     string    `json:"step,omitempty"`
	AuthURL  string    `json:"auth_url,omitempty"`
	Accounts []Account `json:"accounts,omitempty"`
	Error    string    `json:"error,omitempty"`
}

type NodeView struct {
	ID        string     `json:"id"`
	Name      string     `json:"name"`
	Owner     bool       `json:"owner"`
	Local     bool       `json:"local"`
	Connected bool       `json:"connected"`
	RevokedAt *time.Time `json:"revoked_at,omitempty"`
}

// WebhookView never carries the secret: only creation and rotation return it.
type WebhookView struct {
	ID          string     `json:"id"`
	Name        string     `json:"name"`
	Kind        string     `json:"kind"`
	Auth        string     `json:"auth"`
	Repo        string     `json:"repo,omitempty"`
	URL         string     `json:"url"`
	Enabled     bool       `json:"enabled"`
	Synced      bool       `json:"synced"` // the Worker has this configuration
	Pending     int        `json:"pending"`
	Received    int        `json:"received"`
	Rejected    int        `json:"rejected"`
	Expired     int        `json:"expired"`
	Overflowed  int        `json:"overflowed"`
	LastEventAt *time.Time `json:"last_event_at,omitempty"`
	CreatedAt   time.Time  `json:"created_at"`
}

// WebhookSecret is returned once.
type WebhookSecret struct {
	Webhook WebhookView `json:"webhook"`
	Secret  string      `json:"secret"`
}

// HistoryItem describes a delivery without its body.
type HistoryItem struct {
	ID         string    `json:"id"`
	WebhookID  string    `json:"webhook_id"`
	Event      string    `json:"event,omitempty"`
	Status     string    `json:"status"` // pending, delivered, expired, rejected, overflow
	Reason     string    `json:"reason,omitempty"`
	Size       int       `json:"size"`
	Test       bool      `json:"test,omitempty"`
	ReceivedAt time.Time `json:"received_at"`
}

// View is what Settings shows.
type View struct {
	Available       bool          `json:"available"` // Dory has a Cloudflare OAuth client
	Simulated       bool          `json:"simulated"` // isolated instance against a local stand-in
	Configured      bool          `json:"configured"`
	Status          string        `json:"status"` // none, connected, connecting, offline, revoked, disconnected
	Error           string        `json:"error,omitempty"`
	URL             string        `json:"url,omitempty"`
	AccountName     string        `json:"account_name,omitempty"`
	OwnerNode       string        `json:"owner_node,omitempty"`
	IsOwner         bool          `json:"is_owner"`
	Version         string        `json:"version,omitempty"`
	UpdateAvailable bool          `json:"update_available"` // the owner brings another version
	LastContactAt   *time.Time    `json:"last_contact_at,omitempty"`
	Pending         int           `json:"pending"`
	Limits          Limits        `json:"limits"`
	Setup           *Setup        `json:"setup,omitempty"`
	Nodes           []NodeView    `json:"nodes"`
	Webhooks        []WebhookView `json:"webhooks"`
}

// Event is a verified delivery already stored in the local database.
type Event struct {
	ID          string            `json:"id"`
	WebhookID   string            `json:"webhook_id"`
	Kind        string            `json:"kind"`
	Repo        string            `json:"repo,omitempty"`
	ContentType string            `json:"content_type"`
	Headers     map[string]string `json:"headers"` // lower case names
	Body        []byte            `json:"-"`
	Test        bool              `json:"test,omitempty"`
	ReceivedAt  time.Time         `json:"received_at"`
}

// TestResult is the answer of the public URL to a test delivery.
type TestResult struct {
	ID     string `json:"id"`
	Status string `json:"status"` // a history status: pending once accepted
}

// History lists recent deliveries.
type History struct {
	Events []HistoryItem `json:"events"`
}

// SetupRequest starts an operation in the user's Cloudflare account.
type SetupRequest struct {
	Action string `json:"action"`
	Node   string `json:"node,omitempty"` // node that runs an update; empty is this one
}

// WebhookInput creates a webhook.
type WebhookInput struct {
	Name string `json:"name"`
	Kind string `json:"kind"`
	Auth string `json:"auth"`
	Repo string `json:"repo,omitempty"`
}
