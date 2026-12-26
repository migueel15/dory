package app

import (
	"context"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/domain/board"
	"github.com/migueel15/dory/internal/domain/cycle"
)

// CheckDone accepts a task without any unmerged open/draft pull request,
// checking thread_pulls, external closing PRs and legacy task fields against
// the local pull request cache.
func (a *Tasks) CheckDone(ctx context.Context, t data.Task) error {
	pulls, err := a.cachedPulls(ctx)
	if err != nil {
		return err
	}
	names, err := a.repositoryNames(ctx)
	if err != nil {
		return err
	}
	repo := taskRepo(t, names)

	historical := map[pullKey]bool{}
	// 1. Check all PRs linked via threads of this task (thread_pulls).
	if t.ID != "" {
		// Include archived threads and preserve both ListAll orders so the
		// first blocking PR stays the same. Only archived links are excluded.
		rows, err := a.Store.LocalDB().QueryContext(ctx, `
			SELECT th.cycle_started_at, tp.created_at, tp.repository_id, tp.number
			FROM threads th
			JOIN thread_pulls tp ON tp.thread_id = th.id
			WHERE th.task_id = ? AND tp.archived_at IS NULL
			ORDER BY th.created_at, th.id, tp.created_at, tp.repository_id, tp.number`, t.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var cycleStart *string
			var linkedAt, repositoryID string
			var number int64
			if err := rows.Scan(&cycleStart, &linkedAt, &repositoryID, &number); err != nil {
				return err
			}
			rName := names[repositoryID]
			if rName == "" {
				rName = repo
			}
			key := pullNumberKey(rName, number)
			if !cycle.Current(cycleStart, linkedAt, "") {
				historical[key] = true
				continue
			}
			if state := pulls[key].state; state == "" || state == "open" || state == "draft" {
				return openPullError(number)
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
	}

	// 2. Check legacy pr_number / branch on the task itself.
	number := t.PRNumber
	state := ""
	if key, ok := taskPullKey(repo, t); ok {
		p := pulls[key]
		state = p.state
		if number == nil && p.number > 0 {
			n := int64(p.number)
			number = &n
		}
	}
	if number != nil && historical[pullNumberKey(repo, *number)] {
		return nil
	}
	if number == nil || state == string(board.Done) || state == "merged" || state == "closed" {
		return nil
	}
	return openPullError(*number)
}

func openPullError(number int64) error {
	return data.ErrInvalid.Msgf("the task has an unmerged pull request (#%d); it cannot be marked done", number).With("reason", "open_pull_request").With("number", number)
}

// ClearValidatingForPull clears stage="validating" on tasks linked to a PR
// when that PR transitions out of draft (e.g. marked ready for review).
func (a *Tasks) ClearValidatingForPull(ctx context.Context, repo string, number int) {
	if repo == "" || number <= 0 {
		return
	}
	names, err := a.repositoryNames(ctx)
	if err != nil {
		return
	}
	repoIDs := map[string]bool{}
	for id, name := range names {
		if name == repo {
			repoIDs[id] = true
		}
	}
	taskIDs := map[string]bool{}
	if tps, err := a.Store.ThreadPulls().ListAll(ctx, data.Filter{Fields: map[string]any{"number": int64(number)}}); err == nil {
		for _, tp := range tps {
			if len(repoIDs) > 0 && !repoIDs[tp.RepositoryID] {
				continue
			}
			if th, err := a.Store.Threads().Get(ctx, tp.ThreadID); err == nil && th.TaskID != nil && *th.TaskID != "" && cycle.Current(th.CycleStartedAt, tp.CreatedAt, "") {
				taskIDs[*th.TaskID] = true
			}
		}
	}
	if tasks, err := a.Store.Tasks().ListAll(ctx, data.Filter{Fields: map[string]any{"stage": "validating"}}); err == nil {
		for _, t := range tasks {
			if t.PRNumber != nil && *t.PRNumber == int64(number) && (t.RepositoryID == nil || len(repoIDs) == 0 || repoIDs[*t.RepositoryID]) {
				taskIDs[t.ID] = true
			}
		}
	}
	for id := range taskIDs {
		t, err := a.Store.Tasks().Get(ctx, id)
		if err != nil || t.Stage != "validating" {
			continue
		}
		next := "ready"
		if t.Source != "" && t.Source != "internal" {
			next = ""
		}
		_, _ = a.Store.Tasks().Patch(ctx, t.ID, data.Fields{"stage": next})
	}
}

// Cards derives the board state of the given tasks.
func (a *Tasks) Cards(ctx context.Context, tasks []data.Task) ([]Card, error) {
	return a.cards(ctx, tasks)
}
