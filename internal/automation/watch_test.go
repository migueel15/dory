package automation

import (
	"context"
	"testing"

	"github.com/migueel15/dory/internal/signals"
)

func TestWatchPullIdempotentAndFinishesOnClose(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	a, created, err := e.WatchPull(ctx, Actor{}, e.thread.ID, "Owner/Repo", 7)
	if err != nil || !created {
		t.Fatalf("create watch: created=%v err=%v", created, err)
	}
	e.background.Wait()
	if !a.Trigger.Watch || a.Trigger.Repo != "owner/repo" || a.Trigger.Number != 7 || a.Status != StatusActive ||
		len(a.Trigger.Types) != len(WatchTypes) || len(a.Actions) != 1 || a.Actions[0].Kind != ActionThread {
		t.Fatalf("watch automation = %+v", a)
	}
	same, created, err := e.WatchPull(ctx, Actor{}, e.thread.ID, "owner/repo", 7)
	if err != nil || created || same.ID != a.ID {
		t.Fatalf("second watch: id=%s created=%v err=%v", same.ID, created, err)
	}
	rules, err := e.all(ctx)
	if err != nil || len(rules) != 1 {
		t.Fatalf("rules = %+v, err = %v", rules, err)
	}

	for _, tc := range []struct {
		typ  string
		want string
	}{
		{signals.PullMerged, "La PR se fusionó"},
		{signals.PullClosed, "La PR se cerró"},
	} {
		t.Run(tc.typ, func(t *testing.T) {
			e := setup(t)
			a, _, err := e.WatchPull(ctx, Actor{}, e.thread.ID, "owner/repo", 7)
			if err != nil {
				t.Fatal(err)
			}
			e.background.Wait()
			ev := signals.Event{ID: "ev-" + tc.typ, Source: signals.SourceGitHub, Type: tc.typ, Repo: "owner/repo", Number: 7, OccurredAt: e.now}
			e.emit(t, ev)
			e.Tick(ctx)
			got, err := e.get(ctx, a.ID)
			if err != nil || got.Status != StatusFinished || got.StatusReason != tc.want || len(e.f.sent) != 1 {
				t.Fatalf("watch = %+v, sent=%+v, err=%v", got, e.f.sent, err)
			}
		})
	}
}

func TestWatchValidation(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	if _, _, err := e.WatchPull(ctx, Actor{}, e.thread.ID, "owner/repo", 0); err == nil {
		t.Fatal("watch without PR number accepted")
	}
	if _, err := e.Create(ctx, Actor{}, Input{
		Name: "bad", Trigger: Trigger{Source: signals.SourceSchedule, Schedule: &Schedule{EveryMinutes: 5}, Watch: true},
		Actions: []Action{{Kind: ActionNotify}},
	}); err == nil {
		t.Fatal("non-GitHub watch accepted")
	}
}
