package automation

import (
	"context"
	"fmt"
	"strings"

	"github.com/migueel15/dory/internal/signals"
)

// WatchTypes are the GitHub events a PR watch follows.
var WatchTypes = []string{
	signals.CIFinished, signals.ReviewSubmitted, signals.CommentCreated,
	signals.PullUpdated, signals.PullReady, signals.PullMerged, signals.PullClosed,
}

// WatchPull returns the active watch subscription of a PR in a thread,
// creating it when it does not exist. Calling it repeatedly is idempotent.
func (s *Service) WatchPull(ctx context.Context, actor Actor, threadID, repo string, number int) (Automation, bool, error) {
	threadID = strings.TrimSpace(threadID)
	repo = strings.ToLower(strings.TrimSpace(repo))
	if threadID == "" || repo == "" || number <= 0 {
		return Automation{}, false, invalid("Indica el hilo, el repositorio y el número de la PR")
	}
	rules, err := s.all(ctx)
	if err != nil {
		return Automation{}, false, err
	}
	for _, a := range rules {
		if a.Status == StatusActive && a.ThreadID == threadID && a.Trigger.Source == signals.SourceGitHub &&
			a.Trigger.Watch && strings.EqualFold(a.Trigger.Repo, repo) && a.Trigger.Number == number && actor.visible(a) {
			return a, false, nil
		}
	}
	instructions := fmt.Sprintf("Han llegado novedades de la PR #%d (%s). Revisa el evento (CI, revisión, comentario o cierre/merge): si la CI falla, corrige el problema; si hay una revisión o comentario, atiéndelo; si la PR se ha fusionado o cerrado, informa del resultado sin hacer más cambios.", number, repo)
	a, err := s.Create(ctx, actor, Input{
		Name:     fmt.Sprintf("Vigilar PR #%d en %s", number, repo),
		ThreadID: threadID,
		Trigger: Trigger{
			Source: signals.SourceGitHub,
			Types:  append([]string(nil), WatchTypes...),
			Repo:   repo,
			Number: number,
			Watch:  true,
		},
		Actions: []Action{{
			Kind:         ActionThread,
			ThreadID:     threadID,
			Instructions: instructions,
		}},
	})
	return a, err == nil, err
}

// UnwatchPull deletes the watch subscriptions of a PR in a thread, including
// paused or finished ones. It leaves custom automations untouched.
func (s *Service) UnwatchPull(ctx context.Context, actor Actor, threadID, repo string, number int) ([]string, error) {
	threadID = strings.TrimSpace(threadID)
	repo = strings.ToLower(strings.TrimSpace(repo))
	if threadID == "" || repo == "" || number <= 0 {
		return nil, invalid("Indica el hilo, el repositorio y el número de la PR")
	}
	rules, err := s.List(ctx, actor, threadID)
	if err != nil {
		return nil, err
	}
	var removed []string
	for _, v := range rules {
		t := v.Trigger
		if t.Source != signals.SourceGitHub || !t.Watch || !strings.EqualFold(t.Repo, repo) || t.Number != number {
			continue
		}
		if err := s.Delete(ctx, actor, v.ID); err != nil {
			return removed, err
		}
		removed = append(removed, v.ID)
	}
	return removed, nil
}
