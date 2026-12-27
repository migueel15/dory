package mcp

import (
	"context"
	"encoding/json"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/mcp/toolindex"
)

type memoryInput struct {
	ID      string   `json:"id,omitempty" jsonschema:"Set to update an existing memory"`
	Scope   string   `json:"scope,omitempty" jsonschema:"global, project or node"`
	ScopeID string   `json:"scope_id,omitempty" jsonschema:"Project id or node id; empty for global"`
	Kind    string   `json:"kind,omitempty" jsonschema:"decision, lesson or context"`
	Title   string   `json:"title,omitempty"`
	Content string   `json:"content,omitempty"`
	Labels  []string `json:"labels,omitempty"`
}

type recallInput struct {
	ID        string   `json:"id,omitempty" jsonschema:"Read one memory by id; the other fields are ignored"`
	Query     string   `json:"query,omitempty" jsonschema:"Words to search; empty lists by filters"`
	ProjectID string   `json:"project_id,omitempty" jsonschema:"Only the memories of this project"`
	Labels    []string `json:"labels,omitempty" jsonschema:"Memories that carry all these labels"`
	Kind      string   `json:"kind,omitempty"`
	Limit     int      `json:"limit,omitempty" jsonschema:"Most memories to return; default 8, best match first"`
}

func addMemoryTools(ts *toolset, s *Deps) {
	ts.group("memory", toolindex.ScopeAll)
	add(ts, "remember", "Save a decision the user agreed or a verified lesson the code does not tell. Scope defaults to this thread's project; a memory with the same title in that scope is updated instead of duplicated.", func(ctx context.Context, in memoryInput) (any, error) {
		if in.ID == "" && in.Scope == "" {
			thread, _ := ctx.Value(threadKey{}).(string)
			in.Scope, in.ScopeID = s.Memories.ThreadScope(ctx, thread)
		}
		return s.Memories.Remember(ctx, app.RememberInput{ID: in.ID, Scope: in.Scope, ScopeID: in.ScopeID, Kind: in.Kind, Title: in.Title, Content: in.Content, Labels: in.Labels})
	})
	add(ts, "recall", "Find a few memories by text, project, labels or kind, best match first, or read one by id.", func(ctx context.Context, in recallInput) (any, error) {
		return s.Memories.Recall(ctx, app.RecallInput{ID: in.ID, Query: in.Query, ProjectID: in.ProjectID, Labels: in.Labels, Kind: in.Kind, Limit: in.Limit})
	})
	add(ts, "search", "Search tasks and memories by text, optionally narrowed to a project.", func(ctx context.Context, in struct {
		Query     string `json:"query"`
		ProjectID string `json:"project_id,omitempty" jsonschema:"Optional project ID to filter tasks and project memories"`
	}) (any, error) {
		if in.ProjectID == "" {
			return s.Store.Search(ctx, in.Query, 20)
		}
		hits, err := s.Store.Search(ctx, in.Query, 100)
		if err != nil {
			return nil, err
		}
		out := make([]data.Hit, 0, min(len(hits), 20))
		for _, h := range hits {
			var meta struct {
				ProjectID string `json:"project_id"`
				ScopeID   string `json:"scope_id"`
			}
			_ = json.Unmarshal(h.Record, &meta)
			if meta.ProjectID == in.ProjectID || meta.ScopeID == in.ProjectID {
				out = append(out, h)
				if len(out) == 20 {
					break
				}
			}
		}
		return out, nil
	})
}
