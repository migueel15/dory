package app

import (
	"context"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/domain/board"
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

	// 1. Check all PRs linked via threads of this task (thread_pulls).
	if t.ID != "" {
		threads, err := a.Store.Threads().ListAll(ctx, data.Filter{Fields: map[string]any{"task_id": t.ID}})
		if err != nil {
			return err
		}
		for _, th := range threads {
			tps, err := a.Store.ThreadPulls().ListByThread(ctx, th.ID)
			if err != nil {
				return err
			}
			for _, tp := range tps {
				rName := names[tp.RepositoryID]
				if rName == "" {
					rName = repo
				}
				state := "open"
				if p, ok := pulls[pullNumberKey(rName, tp.Number)]; ok && p.state != "" {
					state = p.state
				}
				if state == "open" || state == "draft" {
					return openPullError(tp.Number)
				}
			}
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
			if th, err := a.Store.Threads().Get(ctx, tp.ThreadID); err == nil && th.TaskID != nil && *th.TaskID != "" {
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

// FinishTask is disabled: thread archiving is manual only.
func (a *Tasks) FinishTask(ctx context.Context, taskID string) {}

// Finish is disabled: thread archiving is manual only.
func (a *Tasks) Finish(ctx context.Context) {}

// FinishSoon is disabled: thread archiving is manual only.
func (a *Tasks) FinishSoon(ctx context.Context) {}

// Cards derives the board state of the given tasks.
func (a *Tasks) Cards(ctx context.Context, tasks []data.Task) ([]Card, error) {
	return a.cards(ctx, tasks)
}
