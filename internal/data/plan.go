package data

import (
	"context"
	"time"

	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/schema"
)

// AcceptPlan marks the supplied plan version accepted without modifying task.stage.
func (s *Store) AcceptPlan(ctx context.Context, p Plan) (Task, Plan, error) {
	var task Task
	var plan Plan
	err := s.log.Tx(ctx, func(tx *oplog.Tx) error {
		planSpec, _ := schema.Lookup("plan")
		at := s.now().UTC().Format(time.RFC3339Nano)
		var err error
		plan, err = s.Plans().patchTx(ctx, tx, planSpec, p.ID, &p.UpdatedAt, Fields{"accepted_at": at})
		if err != nil {
			return err
		}
		task, err = s.Tasks().get(ctx, tx, plan.TaskID, false)
		return err
	})
	if err != nil {
		return Task{}, Plan{}, err
	}
	return task, plan, nil
}

// BoardPlanAcceptance maps tasks with active plans to whether any version is accepted.
func (s *Store) BoardPlanAcceptance(ctx context.Context) (map[string]bool, error) {
	rows, err := s.readDB().QueryContext(ctx, `SELECT task_id, MAX(accepted_at IS NOT NULL)
		FROM plans WHERE archived_at IS NULL GROUP BY task_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byTask := map[string]bool{}
	for rows.Next() {
		var taskID string
		var accepted bool
		if err := rows.Scan(&taskID, &accepted); err != nil {
			return nil, err
		}
		byTask[taskID] = accepted
	}
	return byTask, rows.Err()
}
