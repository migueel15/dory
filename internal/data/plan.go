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

// PlanRevision exposes the selector metadata. Only the two bodies used for
// comparison are read, in the same snapshot as the list.
type PlanRevision struct {
	Revision int64  `json:"revision"`
	Author   string `json:"author"`
	SavedAt  string `json:"saved_at"`
	Body     string `json:"-"`
}

func (s *Store) PlanRevisions(ctx context.Context, id string, revision int64) ([]PlanRevision, error) {
	rows, err := s.readDB().QueryContext(ctx, `SELECT revision, author, saved_at,
		CASE WHEN revision = ?2 OR revision = (
			SELECT max(revision) FROM plan_revisions WHERE plan_id = ?1 AND revision < ?2
		) THEN body_md ELSE '' END
		FROM plan_revisions WHERE plan_id = ?1 ORDER BY revision DESC`, id, revision)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []PlanRevision
	for rows.Next() {
		var v PlanRevision
		if err := rows.Scan(&v.Revision, &v.Author, &v.SavedAt, &v.Body); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
