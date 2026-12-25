package data

import "encoding/json"

// Automation is the stored form of a rule; internal/automation gives its JSON
// columns their types.
type Automation struct {
	ID           string          `json:"id"`
	Name         string          `json:"name"`
	ThreadID     string          `json:"thread_id"`
	NodeID       string          `json:"node_id"`
	Status       string          `json:"status"`
	StatusReason string          `json:"status_reason"`
	Trigger      json.RawMessage `json:"trigger"`
	Actions      json.RawMessage `json:"actions"`
	Limits       json.RawMessage `json:"limits"`
	CreatedBy    string          `json:"created_by"`
	CreatedIn    string          `json:"created_in"`
	Runs         int64           `json:"runs"`
	LastRunAt    *string         `json:"last_run_at"`
	ActivatedAt  *string         `json:"activated_at"`
	CreatedAt    string          `json:"created_at"`
	UpdatedAt    string          `json:"updated_at"`
	ArchivedAt   *string         `json:"archived_at"`
}

func (s *Store) Automations() Resource[Automation] { return Resource[Automation]{s, "automation"} }
