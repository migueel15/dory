package data

import (
	"context"
	"encoding/json"
)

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

// AutomationGroups includes destinations of paused rules that can be resumed.
func (s *Store) AutomationGroups(ctx context.Context) ([]string, error) {
	return s.ids(ctx, `SELECT DISTINCT json_extract(act.value, ?1) AS group_id
		FROM automations a, json_each(a.actions) act
		WHERE a.archived_at IS NULL AND group_id IS NOT NULL`, "$.new_thread.group_id")
}
