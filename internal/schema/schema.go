// Package schema describes the entities shared by all nodes.
package schema

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
)

type Kind int

const (
	Text Kind = iota
	Int
	Bool
	JSON
	Time // RFC3339Nano text
)

type Column struct {
	Name     string
	Kind     Kind
	Default  any
	Nullable bool
}

type Entity struct {
	Name, Table string
	// Key values form the operation id, joined by "/" for composite keys.
	Key     []string
	Columns []Column
	// Unique collisions are resolved by giving the smallest id the value.
	Unique string
	// Merge preserves concurrent versions of this text column.
	Merge string
}

// ColumnNames returns the mutable columns in replication order.
func (e Entity) ColumnNames() []string {
	names := make([]string, len(e.Columns))
	for i, col := range e.Columns {
		names[i] = col.Name
	}
	return names
}

func (e Entity) Column(name string) (Column, bool) {
	for _, col := range e.Columns {
		if col.Name == name {
			return col, true
		}
	}
	return Column{}, false
}

func (e Entity) IsJSON(name string) bool {
	col, ok := e.Column(name)
	return ok && col.Kind == JSON
}

// Defaults returns the explicit defaults applied on creation.
func (e Entity) Defaults() map[string]any {
	defaults := make(map[string]any)
	for _, col := range e.Columns {
		if col.Default != nil {
			defaults[col.Name] = cloneDefault(col.Default)
		}
	}
	return defaults
}

func cloneDefault(value any) any {
	switch v := value.(type) {
	case map[string]any:
		copy := maps.Clone(v)
		for key, item := range copy {
			copy[key] = cloneDefault(item)
		}
		return copy
	case []any:
		copy := slices.Clone(v)
		for i, item := range copy {
			copy[i] = cloneDefault(item)
		}
		return copy
	default:
		return value
	}
}

func cloneEntity(e Entity) Entity {
	e.Key = slices.Clone(e.Key)
	e.Columns = slices.Clone(e.Columns)
	for i, col := range e.Columns {
		e.Columns[i].Default = cloneDefault(col.Default)
	}
	return e
}

func Lookup(name string) (Entity, bool) {
	for _, e := range registry {
		if e.Name == name {
			return cloneEntity(e), true
		}
	}
	return Entity{}, false
}

func All() []Entity {
	entities := make([]Entity, len(registry))
	for i, e := range registry {
		entities[i] = cloneEntity(e)
	}
	return entities
}

// Hash identifies the ordered schema, including defaults and conflict rules.
func Hash() string {
	raw, err := json.Marshal(registry)
	if err != nil {
		panic(err)
	}
	return fmt.Sprintf("%x", sha256.Sum256(raw))
}

var registry = []Entity{
	// purge marks a row as deleted for good on every node (ADR-050). It goes
	// first so receivers know the marks before the rows they affect.
	{Name: "purge", Table: "purges", Key: []string{"id"},
		Columns: []Column{
			{Name: "entity", Kind: Text},
			{Name: "target_id", Kind: Text},
			{Name: "reason", Kind: Text, Default: "manual"},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "project", Table: "projects", Key: []string{"id"},
		Unique: "slug",
		Columns: []Column{
			{Name: "slug", Kind: Text},
			{Name: "name", Kind: Text},
			{Name: "description", Kind: Text},
			{Name: "icon", Kind: Text},
			{Name: "color", Kind: Text},
			{Name: "board_scope", Kind: Text},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "repository", Table: "repositories", Key: []string{"id"},
		Columns: []Column{
			{Name: "project_id", Kind: Text},
			{Name: "remote_url", Kind: Text},
			{Name: "default_branch", Kind: Text, Default: "main"},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "project_location", Table: "project_locations", Key: []string{"project_id", "node_id"},
		Columns: []Column{
			{Name: "path", Kind: Text},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},

	{Name: "repository_location", Table: "repository_locations", Key: []string{"repository_id", "node_id"},
		Columns: []Column{
			{Name: "path", Kind: Text},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "task", Table: "tasks", Key: []string{"id"},
		Columns: []Column{
			{Name: "source", Kind: Text, Default: "internal"},
			{Name: "external_id", Kind: Text},
			{Name: "project_id", Kind: Text, Nullable: true},
			{Name: "repository_id", Kind: Text, Nullable: true},
			{Name: "number", Kind: Int, Nullable: true},
			{Name: "title", Kind: Text},
			{Name: "description", Kind: Text},
			{Name: "stage", Kind: Text, Default: "inbox"},
			{Name: "branch", Kind: Text},
			{Name: "issue_number", Kind: Int, Nullable: true},
			{Name: "pr_number", Kind: Int, Nullable: true},
			{Name: "position", Kind: Text},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "thread_pull", Table: "thread_pulls", Key: []string{"thread_id", "repository_id", "number"},
		Columns: []Column{
			{Name: "branch", Kind: Text},
			{Name: "linked_by", Kind: Text, Default: "manual"},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "task_dependency", Table: "task_dependencies", Key: []string{"task_id", "depends_on_id"},
		Columns: []Column{
			{Name: "created_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "plan", Table: "plans", Key: []string{"id"},
		Columns: []Column{
			{Name: "task_id", Kind: Text},
			{Name: "version", Kind: Int},
			{Name: "sections", Kind: JSON, Default: map[string]any{}},
			{Name: "open_questions", Kind: JSON, Default: []any{}},
			{Name: "author", Kind: Text, Default: "agent"},
			{Name: "accepted_at", Kind: Time, Nullable: true},
			{Name: "body_md", Kind: Text},
			{Name: "revision", Kind: Int},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "memory", Table: "memories", Key: []string{"id"},
		Merge: "content",
		Columns: []Column{
			{Name: "scope", Kind: Text},
			{Name: "scope_id", Kind: Text},
			{Name: "kind", Kind: Text, Default: "context"},
			{Name: "title", Kind: Text},
			{Name: "content", Kind: Text},
			{Name: "labels", Kind: JSON, Default: []any{}},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "skill", Table: "skills", Key: []string{"id"},
		Unique: "name",
		Columns: []Column{
			{Name: "name", Kind: Text},
			{Name: "description", Kind: Text},
			{Name: "body_md", Kind: Text},
			{Name: "files", Kind: JSON, Default: map[string]any{}},
			{Name: "version", Kind: Int},
			{Name: "targets", Kind: JSON, Default: map[string]any{}},
			{Name: "source", Kind: Text},
			{Name: "system_version", Kind: Int},
			{Name: "forked_from", Kind: Text, Nullable: true},
			{Name: "disabled_at", Kind: Time, Nullable: true},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "skill_state", Table: "skill_states", Key: []string{"skill_id", "node_id"},
		Columns: []Column{
			{Name: "status", Kind: Text},
			{Name: "version", Kind: Int},
			{Name: "message", Kind: Text},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "agent_instruction", Table: "agent_instructions", Key: []string{"id"},
		Columns: []Column{
			{Name: "body_md", Kind: Text},
			{Name: "version", Kind: Int},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "notice", Table: "notices", Key: []string{"id"},
		Columns: []Column{
			{Name: "kind", Kind: Text},
			{Name: "title", Kind: Text},
			{Name: "body", Kind: Text},
			{Name: "url", Kind: Text},
			{Name: "presented_at", Kind: Time, Nullable: true},
			{Name: "read_at", Kind: Time, Nullable: true},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "setting", Table: "settings", Key: []string{"id"},
		Columns: []Column{
			{Name: "value", Kind: Text},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "thread", Table: "threads", Key: []string{"id"},
		Columns: []Column{
			{Name: "node_id", Kind: Text},
			{Name: "project_id", Kind: Text, Nullable: true},
			{Name: "task_id", Kind: Text, Nullable: true},
			{Name: "task_linked_at", Kind: Time, Nullable: true},
			{Name: "parent_id", Kind: Text, Nullable: true},
			{Name: "origin_id", Kind: Text, Nullable: true},
			{Name: "side_of", Kind: Text, Nullable: true},
			{Name: "captain_promoted_at", Kind: Time, Nullable: true},
			{Name: "captain_status", Kind: Text, Default: ""},
			{Name: "captain_id", Kind: Text, Nullable: true},
			{Name: "captain_instructions", Kind: Text, Default: ""},
			{Name: "captain_crew_instructions", Kind: Text, Default: ""},
			{Name: "provider", Kind: Text},
			{Name: "model", Kind: Text},
			{Name: "effort", Kind: Text},
			{Name: "runtime_mode", Kind: Text, Default: "full-access"},
			{Name: "mode", Kind: Text, Default: "code"},
			{Name: "title", Kind: Text},
			{Name: "kind", Kind: Text, Default: "implement"},
			{Name: "branch", Kind: Text},
			{Name: "pinned_at", Kind: Time, Nullable: true},
			{Name: "read_at", Kind: Time, Nullable: true},
			{Name: "snoozed_until", Kind: Time, Nullable: true},
			{Name: "cycle_started_at", Kind: Time, Nullable: true},
			{Name: "settled_at", Kind: Time, Nullable: true},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "artifact", Table: "artifacts", Key: []string{"id"},
		Columns: []Column{
			{Name: "kind", Kind: Text, Default: "document"},
			{Name: "title", Kind: Text},
			{Name: "project_id", Kind: Text, Nullable: true},
			{Name: "body", Kind: Text},
			{Name: "revision", Kind: Int},
			{Name: "author", Kind: Text, Default: "user"},
			{Name: "metadata", Kind: JSON, Default: map[string]any{}},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "artifact_link", Table: "artifact_links", Key: []string{"artifact_id", "thread_id"},
		Columns: []Column{
			{Name: "created_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "artifact_data", Table: "artifact_data", Key: []string{"artifact_id", "key"},
		Columns: []Column{
			{Name: "value", Kind: Text},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "deleted", Kind: Int},
		},
	},
	// connector holds the public definition of a remote MCP server. Secrets
	// live only in the local connector_credentials table and never replicate.
	{Name: "connector", Table: "connectors", Key: []string{"id"},
		Unique: "slug",
		Columns: []Column{
			{Name: "slug", Kind: Text},
			{Name: "name", Kind: Text},
			{Name: "icon", Kind: Text, Default: ""},
			{Name: "url", Kind: Text},
			{Name: "scope", Kind: Text, Default: "both"},
			{Name: "enabled", Kind: Int, Default: 1},
			{Name: "auth_kind", Kind: Text, Default: "none"},
			{Name: "preset", Kind: Text, Default: ""},
			{Name: "owner_node", Kind: Text, Default: ""},
			{Name: "oauth_config_json", Kind: JSON, Default: map[string]any{}},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	// The relay entities hold no secret in clear: webhook secrets are sealed
	// for each node (ADR-069).
	{Name: "relay", Table: "relays", Key: []string{"id"},
		Columns: []Column{
			{Name: "url", Kind: Text},
			{Name: "script_name", Kind: Text},
			{Name: "account_id", Kind: Text},
			{Name: "account_name", Kind: Text},
			{Name: "owner_node", Kind: Text},
			{Name: "worker_version", Kind: Text},
			{Name: "limits", Kind: JSON, Default: map[string]any{}},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "relay_node", Table: "relay_nodes", Key: []string{"node_id"},
		Columns: []Column{
			{Name: "public_key", Kind: Text},
			{Name: "token_hash", Kind: Text},
			{Name: "revoked_at", Kind: Time, Nullable: true},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	{Name: "relay_webhook", Table: "relay_webhooks", Key: []string{"id"},
		Columns: []Column{
			{Name: "name", Kind: Text},
			{Name: "kind", Kind: Text, Default: "generic"},
			{Name: "auth", Kind: Text, Default: "bearer"},
			{Name: "repo", Kind: Text},
			{Name: "sealed_secrets", Kind: JSON, Default: map[string]any{}},
			{Name: "external_id", Kind: Text},
			{Name: "enabled", Kind: Int, Default: 1},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
	// Automations replicate; only node_id evaluates them (ADR-070).
	{Name: "automation", Table: "automations", Key: []string{"id"},
		Columns: []Column{
			{Name: "name", Kind: Text},
			{Name: "thread_id", Kind: Text},
			{Name: "node_id", Kind: Text},
			{Name: "status", Kind: Text, Default: "active"},
			{Name: "status_reason", Kind: Text},
			{Name: "trigger", Kind: JSON, Default: map[string]any{}},
			{Name: "actions", Kind: JSON, Default: []any{}},
			{Name: "limits", Kind: JSON, Default: map[string]any{}},
			{Name: "created_by", Kind: Text, Default: "user"},
			{Name: "created_in", Kind: Text},
			{Name: "runs", Kind: Int, Default: 0},
			{Name: "last_run_at", Kind: Time, Nullable: true},
			{Name: "activated_at", Kind: Time, Nullable: true},
			{Name: "created_at", Kind: Time},
			{Name: "updated_at", Kind: Time},
			{Name: "archived_at", Kind: Time, Nullable: true},
		},
	},
}
