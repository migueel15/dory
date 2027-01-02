package app

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/github"
)

type fakePulls struct {
	open   []github.Pull
	state  github.PullStatus
	cached map[string]github.PullStatus
	calls  int
}

func (f *fakePulls) Open(context.Context, bool) (*github.Overview, error) {
	return &github.Overview{Pulls: f.open}, nil
}

func (f *fakePulls) PullState(_ context.Context, _ string, number *int64, _ string) (github.PullStatus, error) {
	f.calls++
	s := f.state
	if s.Number == 0 && number != nil {
		s.Number = int(*number)
	}
	return s, nil
}

func (f *fakePulls) CachedPullState(repo string, number *int64, branch string) (github.PullStatus, bool) {
	if f.cached == nil {
		return github.PullStatus{}, false
	}
	key := repo + "#" + branch
	if number != nil {
		key = fmt.Sprintf("%s#%d", repo, *number)
	}
	s, ok := f.cached[key]
	return s, ok
}

func newTasks(t *testing.T) (*Tasks, data.Repository) {
	t.Helper()
	ctx := context.Background()
	store, log := openAppStoreWithLog(t)
	project, err := store.Projects().Create(ctx, data.Project{Name: "p"})
	if err != nil {
		t.Fatal(err)
	}
	repo, err := store.Repositories().Create(ctx, data.Repository{ProjectID: project.ID, RemoteURL: "https://github.com/o/r.git"})
	if err != nil {
		t.Fatal(err)
	}
	return &Tasks{Store: store, Node: log.Node()}, repo
}

func TestBoardUsesOnlyTheLocalCache(t *testing.T) {
	ctx := context.Background()
	a, repo := newTasks(t)
	task, err := a.Store.Tasks().Create(ctx, data.Task{Title: "t", RepositoryID: &repo.ID, Branch: "feat"})
	if err != nil {
		t.Fatal(err)
	}
	src := &fakePulls{open: []github.Pull{{Repo: "o/r", Number: 4, HeadRef: "feat", Draft: true, CI: "PENDING", CIPassed: 3, CIPending: 6}}}
	if _, _, err := a.RefreshPulls(ctx, src); err != nil {
		t.Fatal(err)
	}
	cards, err := a.BoardMulti(ctx, TaskFilter{})
	if err != nil || len(cards) != 1 {
		t.Fatalf("cards = %+v: %v", cards, err)
	}
	if c := cards[0]; c.ID != task.ID || c.Column != "working" || c.PRState != "draft" || c.PRNumber == nil || *c.PRNumber != 4 {
		t.Fatalf("card = %+v", c)
	}
	if pulls := cards[0].Pulls; len(pulls) != 1 || pulls[0].CIPassed != 3 || pulls[0].CIPending != 6 {
		t.Fatalf("missing CI progress: %+v", pulls)
	}
	if src.calls != 0 {
		t.Fatalf("PullState calls = %d", src.calls)
	}
}

func TestRefreshPullsCachesFinalStateOnce(t *testing.T) {
	ctx := context.Background()
	a, repo := newTasks(t)
	if _, err := a.Store.Tasks().Create(ctx, data.Task{Title: "t", RepositoryID: &repo.ID, Branch: "feat"}); err != nil {
		t.Fatal(err)
	}
	src := &fakePulls{state: github.PullStatus{Number: 9, State: "merged"}}
	changed, more, err := a.RefreshPulls(ctx, src)
	if err != nil || !changed || more {
		t.Fatalf("changed=%v more=%v err=%v", changed, more, err)
	}
	changed, more, err = a.RefreshPulls(ctx, src)
	if err != nil || changed || more || src.calls != 1 {
		t.Fatalf("second refresh: changed=%v more=%v calls=%d err=%v", changed, more, src.calls, err)
	}
	cards, err := a.BoardMulti(ctx, TaskFilter{})
	if err != nil || len(cards) != 1 || cards[0].Column != "done" {
		t.Fatalf("after refresh: cards=%+v err=%v", cards, err)
	}
}

func TestCheckDoneRefusesUnmergedPull(t *testing.T) {
	ctx := context.Background()
	a, _ := newTasks(t)
	n := int64(3)
	if err := a.CheckDone(ctx, data.Task{PRNumber: &n}); err == nil {
		t.Fatal("expected refusal")
	}
	if err := a.CheckDone(ctx, data.Task{}); err != nil {
		t.Fatal(err)
	}
}

func TestRecordPullStateMarksTaskDone(t *testing.T) {
	ctx := context.Background()
	a, repo := newTasks(t)
	if _, err := a.Store.Tasks().Create(ctx, data.Task{Title: "t", RepositoryID: &repo.ID, Branch: "feat"}); err != nil {
		t.Fatal(err)
	}
	src := &fakePulls{open: []github.Pull{{Repo: "o/r", Number: 7, HeadRef: "feat"}}}
	if _, _, err := a.RefreshPulls(ctx, src); err != nil {
		t.Fatal(err)
	}
	cards, err := a.BoardMulti(ctx, TaskFilter{})
	if err != nil || len(cards) != 1 || cards[0].Column != "ready_to_merge" {
		t.Fatalf("before merge: cards=%+v err=%v", cards, err)
	}
	if err := a.RecordPullState(ctx, "o/r", 7, "draft"); err != nil {
		t.Fatal(err)
	}
	cards, err = a.BoardMulti(ctx, TaskFilter{})
	if err != nil || len(cards) != 1 || cards[0].Column != "working" || cards[0].PRState != "draft" {
		t.Fatalf("after draft: cards=%+v err=%v", cards, err)
	}
	if err := a.RecordPullState(ctx, "o/r", 7, "merged"); err != nil {
		t.Fatal(err)
	}
	cards, err = a.BoardMulti(ctx, TaskFilter{})
	if err != nil || len(cards) != 1 || cards[0].Column != "done" || cards[0].PRState != "merged" {
		t.Fatalf("after merge: cards=%+v err=%v", cards, err)
	}
}

func TestFinishIsIdempotentWithoutThreads(t *testing.T) {
	ctx := context.Background()
	a, _ := newTasks(t)
	a.ArchiveOnFinish = func() bool { return true }
	task, err := a.Store.Tasks().Create(ctx, data.Task{Title: "t", Stage: "cancelled"})
	if err != nil {
		t.Fatal(err)
	}
	a.Threads = &Threads{Store: a.Store, Runtime: batchRuntime{}}
	for i := 1; i <= 2; i++ {
		a.Finish(ctx)
		got, err := a.Store.Tasks().Get(ctx, task.ID)
		if err != nil || got.Stage != task.Stage || got.UpdatedAt != task.UpdatedAt {
			t.Fatalf("after finish %d: task=%+v err=%v", i, got, err)
		}
	}
}

func TestRefreshPullsSeedsFromCachedPullState(t *testing.T) {
	ctx := context.Background()
	a, repo := newTasks(t)
	cached := map[string]github.PullStatus{}
	for i := 1; i <= 12; i++ {
		n := int64(i)
		if _, err := a.Store.Tasks().Create(ctx, data.Task{Title: fmt.Sprintf("t%d", i), RepositoryID: &repo.ID, PRNumber: &n}); err != nil {
			t.Fatal(err)
		}
		cached[fmt.Sprintf("o/r#%d", i)] = github.PullStatus{Number: i, State: "merged"}
	}
	src := &fakePulls{cached: cached}
	changed, more, err := a.RefreshPulls(ctx, src)
	if err != nil || !changed || more || src.calls != 0 {
		t.Fatalf("changed=%v more=%v calls=%d err=%v", changed, more, src.calls, err)
	}
	cards, err := a.BoardMulti(ctx, TaskFilter{})
	if err != nil || len(cards) != 12 {
		t.Fatalf("cards=%d err=%v", len(cards), err)
	}
	for _, c := range cards {
		if c.Column != "done" {
			t.Fatalf("card %s column = %s", c.Title, c.Column)
		}
	}
}

func TestRefreshPullsReportsMoreUntilDrained(t *testing.T) {
	ctx := context.Background()
	a, repo := newTasks(t)
	for i := 1; i <= 10; i++ {
		n := int64(i)
		if _, err := a.Store.Tasks().Create(ctx, data.Task{Title: fmt.Sprintf("t%d", i), RepositoryID: &repo.ID, PRNumber: &n}); err != nil {
			t.Fatal(err)
		}
	}
	src := &fakePulls{state: github.PullStatus{State: "merged"}}
	changed, more, err := a.RefreshPulls(ctx, src)
	if err != nil || !changed || !more || src.calls != taskPullLookups {
		t.Fatalf("first batch: changed=%v more=%v calls=%d err=%v", changed, more, src.calls, err)
	}
	changed, more, err = a.RefreshPulls(ctx, src)
	if err != nil || !changed || more || src.calls != 10 {
		t.Fatalf("second batch: changed=%v more=%v calls=%d err=%v", changed, more, src.calls, err)
	}
	cards, err := a.BoardMulti(ctx, TaskFilter{})
	if err != nil || len(cards) != 10 {
		t.Fatalf("cards=%d err=%v", len(cards), err)
	}
	for _, c := range cards {
		if c.Column != "done" {
			t.Fatalf("card %s column = %s", c.Title, c.Column)
		}
	}
}

func TestLaunchDelegatesToRemoteNodeWithoutLocalCheckout(t *testing.T) {
	ctx := context.Background()
	a, repo := newTasks(t)
	peer := &testPeer{}
	a.Plans = &Plans{Store: a.Store}
	a.Threads = &Threads{Store: a.Store, Node: a.Node, Peers: peer}
	task, err := a.Store.Tasks().Create(ctx, data.Task{
		Title:        "Remote task",
		ProjectID:    &repo.ProjectID,
		RepositoryID: &repo.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	// Repository is NOT cloned on this node, so local launch must fail.
	if _, _, err := a.Launch(ctx, task.ID, LaunchInput{Provider: "claude"}); !errors.Is(err, ErrRepositoryNotCloned) {
		t.Fatalf("local launch err = %v, want ErrRepositoryNotCloned", err)
	}
	// Remote launch on peer node must succeed without a local checkout.
	threadID, branch, err := a.Launch(ctx, task.ID, LaunchInput{Node: "peer-node", Provider: "claude"})
	if err != nil {
		t.Fatalf("remote launch err = %v", err)
	}
	if threadID != "remote-thread" || branch == "" {
		t.Fatalf("threadID=%q branch=%q", threadID, branch)
	}
	if peer.node != "peer-node" || peer.in.RepositoryID != repo.ID || peer.in.TaskID == nil || *peer.in.TaskID != task.ID {
		t.Fatalf("peer call = node:%q in:%+v", peer.node, peer.in)
	}
}

func TestRefreshPullsReconcilesMergedThreadPulls(t *testing.T) {
	ctx := context.Background()
	a, repo := newTasks(t)
	// Task without legacy pr_number or branch, linked only via thread_pulls.
	task, err := a.Store.Tasks().Create(ctx, data.Task{Title: "thread-pull task"})
	if err != nil {
		t.Fatal(err)
	}
	th, err := a.Store.Threads().Create(ctx, data.Thread{Title: "impl", TaskID: &task.ID, Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Store.ThreadPulls().Link(ctx, th.ID, repo.ID, 364, "fix/close", "mcp"); err != nil {
		t.Fatal(err)
	}

	// While open, overview populates task_pulls #364 as open -> ready_to_merge.
	src := &fakePulls{open: []github.Pull{{Repo: "o/r", Number: 364, HeadRef: "fix/close"}}}
	if _, _, err := a.RefreshPulls(ctx, src); err != nil {
		t.Fatal(err)
	}
	cards, err := a.BoardMulti(ctx, TaskFilter{})
	if err != nil || len(cards) != 1 || cards[0].Column != "ready_to_merge" {
		t.Fatalf("while open: cards=%+v err=%v", cards, err)
	}

	// Once merged, #364 disappears from overview; RefreshPulls must resolve it via PullState.
	src.open = nil
	src.state = github.PullStatus{Number: 364, State: "merged"}
	changed, _, err := a.RefreshPulls(ctx, src)
	if err != nil || !changed || src.calls != 1 {
		t.Fatalf("after merge: changed=%v calls=%d err=%v", changed, src.calls, err)
	}
	cards, err = a.BoardMulti(ctx, TaskFilter{})
	if err != nil || len(cards) != 1 || cards[0].Column != "done" || cards[0].PRState != "merged" {
		t.Fatalf("after merge board: cards=%+v err=%v", cards, err)
	}
}

func TestRefreshPullsSeedsMergedThreadPullsFromCache(t *testing.T) {
	ctx := context.Background()
	a, repo := newTasks(t)
	// Task with legacy branch (no pr_number) AND thread_pull #371.
	task, err := a.Store.Tasks().Create(ctx, data.Task{Title: "branch + thread-pull", RepositoryID: &repo.ID, Branch: "feat/371"})
	if err != nil {
		t.Fatal(err)
	}
	th, err := a.Store.Threads().Create(ctx, data.Thread{Title: "impl", TaskID: &task.ID, Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Store.ThreadPulls().Link(ctx, th.ID, repo.ID, 371, "feat/371", "mcp"); err != nil {
		t.Fatal(err)
	}

	src := &fakePulls{open: []github.Pull{{Repo: "o/r", Number: 371, HeadRef: "feat/371"}}}
	if _, _, err := a.RefreshPulls(ctx, src); err != nil {
		t.Fatal(err)
	}

	// Merged PR appears in CachedPullState (pollRepo); must update #371 without extra PullState calls.
	src.open = nil
	src.cached = map[string]github.PullStatus{
		"o/r#371":      {Number: 371, State: "merged"},
		"o/r#feat/371": {Number: 371, State: "merged"},
	}
	changed, _, err := a.RefreshPulls(ctx, src)
	if err != nil || !changed || src.calls != 0 {
		t.Fatalf("after cached merge: changed=%v calls=%d err=%v", changed, src.calls, err)
	}
	cards, err := a.BoardMulti(ctx, TaskFilter{})
	if err != nil || len(cards) != 1 || cards[0].Column != "done" || cards[0].PRState != "merged" {
		t.Fatalf("after cached merge board: cards=%+v err=%v", cards, err)
	}
}

func TestThreadPullsIncludesArchivedThreadsAndDeduplicates(t *testing.T) {
	ctx := context.Background()
	a, repo := newTasks(t)
	repo2, err := a.Store.Repositories().Create(ctx, data.Repository{ProjectID: repo.ProjectID, RemoteURL: "https://github.com/other/r2.git"})
	if err != nil {
		t.Fatal(err)
	}
	captain, err := a.Store.Threads().Create(ctx, data.Thread{Title: "cap", Provider: "codex"})
	if err != nil {
		t.Fatal(err)
	}
	active, err := a.Store.Threads().Create(ctx, data.Thread{Title: "active", Provider: "codex"})
	if err != nil {
		t.Fatal(err)
	}
	archived, err := a.Store.Threads().Create(ctx, data.Thread{Title: "archived", Provider: "codex"})
	if err != nil {
		t.Fatal(err)
	}
	if err := a.Store.ArchiveThread(ctx, archived.ID); err != nil {
		t.Fatal(err)
	}
	other, err := a.Store.Threads().Create(ctx, data.Thread{Title: "other", Provider: "codex"})
	if err != nil {
		t.Fatal(err)
	}
	for _, link := range []struct {
		threadID string
		repoID   string
		number   int64
	}{
		{captain.ID, repo.ID, 20},
		{active.ID, repo.ID, 21},
		{archived.ID, repo.ID, 21},
		{active.ID, repo2.ID, 21},
	} {
		if _, err := a.Store.ThreadPulls().Link(ctx, link.threadID, link.repoID, link.number, "feat/pr", "manual"); err != nil {
			t.Fatal(err)
		}
	}
	src := &fakePulls{open: []github.Pull{
		{Repo: "o/r", Number: 20, HeadRef: "feat/pr", Title: "Cap PR", CI: "SUCCESS", CIPassed: 2},
		{Repo: "o/r", Number: 21, HeadRef: "feat/pr", Title: "Shared PR", Draft: true},
		{Repo: "other/r2", Number: 21, HeadRef: "feat/r2", Title: "Other Repo PR"},
	}}
	if _, _, err := a.RefreshPulls(ctx, src); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Store.ThreadPulls().Link(ctx, archived.ID, repo.ID, 22, "feat/merged", "manual"); err != nil {
		t.Fatal(err)
	}
	if err := a.RecordPullState(ctx, "o/r", 22, "merged"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Store.ThreadPulls().Link(ctx, other.ID, repo.ID, 23, "feat/out", "manual"); err != nil {
		t.Fatal(err)
	}
	if err := a.RecordPullState(ctx, "o/r", 23, "closed"); err != nil {
		t.Fatal(err)
	}

	pulls, err := a.ThreadPulls(ctx, []string{captain.ID, active.ID, archived.ID})
	if err != nil {
		t.Fatal(err)
	}
	if len(pulls) != 4 {
		t.Fatalf("expected 4 pulls, got %+v", pulls)
	}
	type prKey struct {
		repo   string
		number int
	}
	byKey := map[prKey]CardPull{}
	for _, pull := range pulls {
		byKey[prKey{pull.Repo, pull.Number}] = pull
	}
	if len(byKey) != 4 {
		t.Fatalf("expected keys for both repositories, got %+v", pulls)
	}
	if pulls[0].Repo != "o/r" || pulls[0].Number != 20 || pulls[1].Repo != "o/r" || pulls[1].Number != 21 ||
		pulls[2].Repo != "o/r" || pulls[2].Number != 22 || pulls[3].Repo != "other/r2" || pulls[3].Number != 21 {
		t.Fatalf("unexpected deterministic order: %+v", pulls)
	}
	if _, ok := byKey[prKey{"o/r", 23}]; ok {
		t.Fatal("pull of an unselected thread was included")
	}
	if p := byKey[prKey{"o/r", 20}]; p.Title != "Cap PR" || p.State != "open" || p.CI != "SUCCESS" || p.CIPassed != 2 || len(p.ThreadIDs) != 1 || p.ThreadIDs[0] != captain.ID {
		t.Fatalf("unexpected pull o/r#20: %+v", p)
	}
	if p := byKey[prKey{"o/r", 21}]; p.State != "draft" || p.Title != "Shared PR" || len(p.ThreadIDs) != 2 || !slices.Contains(p.ThreadIDs, active.ID) || !slices.Contains(p.ThreadIDs, archived.ID) {
		t.Fatalf("unexpected pull o/r#21: %+v", p)
	}
	if p := byKey[prKey{"o/r", 22}]; p.State != "merged" || len(p.ThreadIDs) != 1 || p.ThreadIDs[0] != archived.ID {
		t.Fatalf("unexpected pull o/r#22: %+v", p)
	}
	if p := byKey[prKey{"other/r2", 21}]; p.State != "open" || p.Title != "Other Repo PR" || len(p.ThreadIDs) != 1 || p.ThreadIDs[0] != active.ID {
		t.Fatalf("unexpected pull other/r2#21: %+v", p)
	}
	if empty, err := a.ThreadPulls(ctx, nil); err != nil || len(empty) != 0 {
		t.Fatalf("empty lookup: %+v %v", empty, err)
	}
}
func TestCheckDoneRefusesThreadPullsAndValidatingDraftFlow(t *testing.T) {
	ctx := context.Background()
	a, repo := newTasks(t)
	task, err := a.Store.Tasks().Create(ctx, data.Task{Title: "draft flow", RepositoryID: &repo.ID, Stage: "ready"})
	if err != nil {
		t.Fatal(err)
	}
	th, err := a.Store.Threads().Create(ctx, data.Thread{Title: "impl", Kind: "implement", TaskID: &task.ID, Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Store.ThreadPulls().Link(ctx, th.ID, repo.ID, 411, "feat/411", "mcp"); err != nil {
		t.Fatal(err)
	}
	if err := a.RecordPullState(ctx, "o/r", 411, "draft"); err != nil {
		t.Fatal(err)
	}

	// Cannot mark done while a draft PR is linked via thread_pulls (even without legacy pr_number).
	if err := a.CheckDone(ctx, task); err == nil {
		t.Fatal("CheckDone accepted task with draft PR in thread_pulls")
	}

	// Without stage=validating and with read thread, draft PR sits in Working (draft_pr).
	cards, err := a.BoardMulti(ctx, TaskFilter{})
	if err != nil || len(cards) != 1 || cards[0].Column != "working" || cards[0].Reason != "draft_pr" {
		t.Fatalf("draft without validating: cards=%+v err=%v", cards, err)
	}

	// Agent explicitly marks validating -> moves to needs_you (ready_to_validate).
	if _, err := a.Patch(ctx, task.ID, nil, data.Fields{"stage": "validating"}); err != nil {
		t.Fatalf("patch validating: %v", err)
	}
	cards, err = a.BoardMulti(ctx, TaskFilter{})
	if err != nil || len(cards) != 1 || cards[0].Column != "needs_you" || cards[0].Reason != "ready_to_validate" {
		t.Fatalf("draft with validating: cards=%+v err=%v", cards, err)
	}

	// Marking PR ready clears validating and moves card to ready_to_merge (no checks/reviewers).
	if err := a.RecordPullState(ctx, "o/r", 411, "open"); err != nil {
		t.Fatal(err)
	}
	a.ClearValidatingForPull(ctx, "o/r", 411)
	updated, err := a.Get(ctx, task.ID)
	if err != nil || updated.Stage == "validating" {
		t.Fatalf("validating not cleared after PR marked ready: stage=%q err=%v", updated.Stage, err)
	}
	cards, err = a.BoardMulti(ctx, TaskFilter{})
	if err != nil || len(cards) != 1 || cards[0].Column != "ready_to_merge" {
		t.Fatalf("open PR ready: cards=%+v err=%v", cards, err)
	}
}

func TestRecordPullStatePersistsStageOnFinish(t *testing.T) {
	ctx := context.Background()
	a, repo := newTasks(t)

	// 1. Internal task in validating + PR merged -> persists stage="done" and derives done.
	tMerged, err := a.Store.Tasks().Create(ctx, data.Task{Title: "internal merged", RepositoryID: &repo.ID, Stage: "validating"})
	if err != nil {
		t.Fatal(err)
	}
	th1, err := a.Store.Threads().Create(ctx, data.Thread{Title: "impl1", Kind: "implement", TaskID: &tMerged.ID, Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Store.ThreadPulls().Link(ctx, th1.ID, repo.ID, 704, "feat/704", "mcp"); err != nil {
		t.Fatal(err)
	}
	if err := a.RecordPullState(ctx, "o/r", 704, "draft"); err != nil {
		t.Fatal(err)
	}
	if err := a.RecordPullState(ctx, "o/r", 704, "merged"); err != nil {
		t.Fatal(err)
	}
	got, err := a.Get(ctx, tMerged.ID)
	if err != nil || got.Stage != "done" {
		t.Fatalf("merged internal task stage = %q, want done (err=%v)", got.Stage, err)
	}
	card, err := a.Card(ctx, tMerged.ID)
	if err != nil || card.Column != "done" {
		t.Fatalf("merged internal task column = %q, want done (err=%v)", card.Column, err)
	}

	// 2. Internal task with 2 PRs: stays validating while 1 is still open, becomes done when both merge.
	tMulti, err := a.Store.Tasks().Create(ctx, data.Task{Title: "multi pr", RepositoryID: &repo.ID, Stage: "validating"})
	if err != nil {
		t.Fatal(err)
	}
	th2, err := a.Store.Threads().Create(ctx, data.Thread{Title: "impl2", Kind: "implement", TaskID: &tMulti.ID, Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Store.ThreadPulls().Link(ctx, th2.ID, repo.ID, 705, "feat/705", "mcp"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Store.ThreadPulls().Link(ctx, th2.ID, repo.ID, 706, "feat/706", "mcp"); err != nil {
		t.Fatal(err)
	}
	if err := a.RecordPullState(ctx, "o/r", 705, "open"); err != nil {
		t.Fatal(err)
	}
	if err := a.RecordPullState(ctx, "o/r", 706, "open"); err != nil {
		t.Fatal(err)
	}
	if err := a.RecordPullState(ctx, "o/r", 705, "merged"); err != nil {
		t.Fatal(err)
	}
	got, err = a.Get(ctx, tMulti.ID)
	if err != nil || got.Stage != "validating" {
		t.Fatalf("multi-PR task with 1 open PR stage = %q, want validating (err=%v)", got.Stage, err)
	}
	if err := a.RecordPullState(ctx, "o/r", 706, "merged"); err != nil {
		t.Fatal(err)
	}
	got, err = a.Get(ctx, tMulti.ID)
	if err != nil || got.Stage != "done" {
		t.Fatalf("multi-PR task with all merged stage = %q, want done (err=%v)", got.Stage, err)
	}

	// 3. Internal task with PR closed without merge -> persists stage="cancelled" and derives cancelled.
	tClosed, err := a.Store.Tasks().Create(ctx, data.Task{Title: "closed unmerged", RepositoryID: &repo.ID, Stage: "ready"})
	if err != nil {
		t.Fatal(err)
	}
	th3, err := a.Store.Threads().Create(ctx, data.Thread{Title: "impl3", Kind: "implement", TaskID: &tClosed.ID, Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Store.ThreadPulls().Link(ctx, th3.ID, repo.ID, 668, "feat/668", "mcp"); err != nil {
		t.Fatal(err)
	}
	if err := a.RecordPullState(ctx, "o/r", 668, "open"); err != nil {
		t.Fatal(err)
	}
	if err := a.RecordPullState(ctx, "o/r", 668, "closed"); err != nil {
		t.Fatal(err)
	}
	got, err = a.Get(ctx, tClosed.ID)
	if err != nil || got.Stage != "cancelled" {
		t.Fatalf("closed-PR internal task stage = %q, want cancelled (err=%v)", got.Stage, err)
	}
	card, err = a.Card(ctx, tClosed.ID)
	if err != nil || card.Column != "cancelled" {
		t.Fatalf("closed-PR internal task column = %q, want cancelled (err=%v)", card.Column, err)
	}

	// 4. External task in validating + PR merged -> clears validating to "" without setting done.
	tExt, err := a.Store.Tasks().Create(ctx, data.Task{Source: "github", ExternalID: "o/r#99", Title: "external issue", RepositoryID: &repo.ID, Stage: "validating"})
	if err != nil {
		t.Fatal(err)
	}
	th4, err := a.Store.Threads().Create(ctx, data.Thread{Title: "impl4", Kind: "implement", TaskID: &tExt.ID, Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Store.ThreadPulls().Link(ctx, th4.ID, repo.ID, 709, "feat/709", "mcp"); err != nil {
		t.Fatal(err)
	}
	if err := a.RecordPullState(ctx, "o/r", 709, "open"); err != nil {
		t.Fatal(err)
	}
	if err := a.RecordPullState(ctx, "o/r", 709, "merged"); err != nil {
		t.Fatal(err)
	}
	got, err = a.Get(ctx, tExt.ID)
	if err != nil || got.Stage != "" {
		t.Fatalf("merged external task stage = %q, want empty (err=%v)", got.Stage, err)
	}
}
