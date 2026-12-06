package mcp

import (
	"context"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/mcp/toolindex"
)

type planReadInput struct {
	TaskID string `json:"task_id"`
}

type planWriteInput struct {
	TaskID   string `json:"task_id"`
	BodyMD   string `json:"body_md" jsonschema:"The whole plan as Markdown"`
	Revision *int64 `json:"revision,omitempty" jsonschema:"Revision returned by plan_read; the save fails if the plan changed since"`
}

type planEditInput struct {
	TaskID   string         `json:"task_id"`
	Edits    []app.TextEdit `json:"edits" jsonschema:"Non-empty list of {old, new} replacements applied atomically against the current plan; each old must appear once and not overlap others"`
	Revision *int64         `json:"revision,omitempty" jsonschema:"Revision returned by plan_read; the edit fails if the plan changed since"`
}

func addPlanTools(ts *toolset, s *Deps) {
	ts.group("plans", toolindex.ScopeCode)
	add(ts, "plan_read", "Read a task's plan (Markdown) and its revision.", func(ctx context.Context, in planReadInput) (any, error) {
		return s.Plans.Document(ctx, in.TaskID)
	})
	add(ts, "plan_write", "Write a task's whole plan. For an existing plan use plan_edit, or pass the revision from plan_read. Only the user accepts it.", func(ctx context.Context, in planWriteInput) (any, error) {
		return s.Plans.WriteByAgent(ctx, in.TaskID, in.BodyMD, in.Revision)
	})
	add(ts, "plan_edit", "Replace one or more exact pieces of a task's plan atomically in a single save; the user sees all changes apply at once. Each old must appear once in the current plan and edits must not overlap. For full rewrites use plan_write.", func(ctx context.Context, in planEditInput) (any, error) {
		if len(in.Edits) == 0 {
			return nil, data.ErrInvalid.Msgf("edits is empty")
		}
		return s.Plans.EditBatchByAgent(ctx, in.TaskID, in.Edits, in.Revision)
	})
}
