package app

import (
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/github"
	"github.com/migueel15/dory/internal/mesh/peerapi"
)

func TestInternalAndGitHubProviders(t *testing.T) {
	ctx := t.Context()
	store := openAppStore(t)

	proj, repo := demoRepo(t, store)

	// InternalProvider
	ip := &InternalProvider{Store: store}
	created, err := ip.Create(ctx, TaskCreateInput{ProjectID: proj.ID, Title: "Internal 1", Description: "D"})
	if err != nil || created.Source != "internal" || created.Title != "Internal 1" {
		t.Fatalf("InternalProvider.Create failed: %+v %v", created, err)
	}
	list, err := ip.List(ctx, TaskFilter{ProjectID: proj.ID})
	if err != nil || len(list) != 1 {
		t.Fatalf("InternalProvider.List failed: %+v %v", list, err)
	}

	// GitHubProvider from cache
	err = UpsertExternalTaskCache(ctx, store.LocalDB(), repo.ID, "org/demo", github.Issue{
		NodeID: "I_42",
		Number: 42,
		Title:  "GH Issue",
		State:  "open",
		Meta:   github.Meta{Assignees: []string{"alice"}},
	}, "Issue body")
	if err != nil {
		t.Fatal(err)
	}
	gp := &GitHubProvider{Store: store}
	ghList, err := gp.List(ctx, TaskFilter{ProjectID: proj.ID, Scope: "mine", Viewer: "alice"})
	if err != nil || len(ghList) != 1 || ghList[0].Title != "GH Issue" || ghList[0].Adopted || ghList[0].ID != data.AdoptedTaskID("github", "I_42") {
		t.Fatalf("GitHubProvider.List failed: %+v %v", ghList, err)
	}
	if rows, err := store.Tasks().ListAll(ctx, data.Filter{Fields: map[string]any{"source": "github"}}); err != nil || len(rows) != 0 {
		t.Fatalf("a cached issue must not create tasks, got %+v: %v", rows, err)
	}
	ghListOther, err := gp.List(ctx, TaskFilter{ProjectID: proj.ID, Scope: "mine", Viewer: "bob"})
	if err != nil || len(ghListOther) != 0 {
		t.Fatalf("expected 0 issues for bob, got %d", len(ghListOther))
	}
}

func TestProjectBoardScope(t *testing.T) {
	ctx := t.Context()
	store := openAppStore(t)
	proj, repo := demoRepo(t, store)
	issue := func(n int, author string, assignees ...string) {
		id := fmt.Sprintf("I_%d", n)
		if err := UpsertExternalTaskCache(ctx, store.LocalDB(), repo.ID, "org/demo", github.Issue{
			NodeID: id, Number: n, Title: id, State: "open", Author: author, Meta: github.Meta{Assignees: assignees},
		}, ""); err != nil {
			t.Fatal(err)
		}
	}
	issue(1, "Alice")        // opened by the viewer
	issue(2, "bob", "alice") // assigned to the viewer
	issue(3, "bob")          // unassigned
	issue(4, "bob", "carol") // of others
	issue(5, "bob", "carol") // of others, but adopted
	tasks := &Tasks{Store: store, Providers: []TaskProvider{&GitHubProvider{Store: store}}}
	if _, err := tasks.Adopt(ctx, data.AdoptedTaskID("github", "I_5")); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		scope, viewer string
		want          []int64
	}{
		{"", "alice", []int64{1, 2, 5}},
		{"mine", "alice", []int64{1, 2, 5}},
		{"mine_or_unassigned", "alice", []int64{1, 2, 3, 5}},
		{"all", "alice", []int64{1, 2, 3, 4, 5}},
		{"none", "alice", []int64{5}},
		{"mine", "", []int64{1, 2, 3, 4, 5}},
		{"none", "", []int64{5}},
	} {
		if _, err := store.Projects().Patch(ctx, proj.ID, data.Fields{"board_scope": c.scope}); err != nil {
			t.Fatal(err)
		}
		list, err := (&GitHubProvider{Store: store}).List(ctx, TaskFilter{Scope: "project", Viewer: c.viewer})
		if err != nil {
			t.Fatal(err)
		}
		got := []int64{}
		for _, u := range list {
			got = append(got, *u.Number)
		}
		slices.Sort(got)
		if !slices.Equal(got, c.want) {
			t.Errorf("scope %q viewer %q: got %v, want %v", c.scope, c.viewer, got, c.want)
		}
	}
}

func TestBranchDetectionRespectsManualUnlink(t *testing.T) {
	ctx := t.Context()
	store := openAppStore(t)
	proj, repo := demoRepo(t, store)
	created, err := store.Tasks().Create(ctx, data.Task{Title: "Internal 1", ProjectID: &proj.ID})
	if err != nil {
		t.Fatal(err)
	}
	th, err := store.Threads().Create(ctx, data.Thread{NodeID: "n1", ProjectID: &proj.ID, TaskID: &created.ID, Provider: "claude", Branch: "feat/auto-pr"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = store.LocalDB().ExecContext(ctx, `
		INSERT INTO task_pulls(repo, ref, number, state, head_ref, updated_at)
		VALUES ('org/demo', '#99', 99, 'open', 'feat/auto-pr', '2026-01-01T00:00:00Z')
	`)
	if err != nil {
		t.Fatal(err)
	}
	tasksApp := &Tasks{Store: store}
	if err := tasksApp.DetectThreadPullsByBranch(ctx, "n1"); err != nil {
		t.Fatal(err)
	}
	tps, err := store.ThreadPulls().ListByThread(ctx, th.ID)
	if err != nil || len(tps) != 1 || tps[0].Number != 99 || tps[0].LinkedBy != "branch" {
		t.Fatalf("expected auto-linked PR #99, got %+v (%v)", tps, err)
	}

	// Manual unlink should not be recreated
	if err := store.ThreadPulls().Unlink(ctx, th.ID, repo.ID, 99); err != nil {
		t.Fatal(err)
	}
	if err := tasksApp.DetectThreadPullsByBranch(ctx, "n1"); err != nil {
		t.Fatal(err)
	}
	tps, err = store.ThreadPulls().ListByThread(ctx, th.ID)
	if err != nil || len(tps) != 0 {
		t.Fatalf("expected unlinked PR #99 to stay unlinked, got %+v", tps)
	}
}

type stubIssueSource struct{ snaps []github.IssueSnapshot }

func (s *stubIssueSource) IssueSnapshots() []github.IssueSnapshot { return s.snaps }

func issue(n int, state string) github.Issue {
	return github.Issue{NodeID: fmt.Sprintf("I_%d", n), Repo: "org/demo", Number: n, Title: fmt.Sprintf("Issue %d", n), State: state}
}

func demoRepo(t *testing.T, store *data.Store) (data.Project, data.Repository) {
	t.Helper()
	proj, err := store.Projects().Create(t.Context(), data.Project{Slug: "demo", Name: "Demo"})
	if err != nil {
		t.Fatal(err)
	}
	repo, err := store.Repositories().Create(t.Context(), data.Repository{ProjectID: proj.ID, RemoteURL: "https://github.com/org/demo.git", DefaultBranch: "main"})
	if err != nil {
		t.Fatal(err)
	}
	return proj, repo
}

func cardsByNumber(t *testing.T, a *Tasks, projectID string) map[int64]Card {
	t.Helper()
	cards, err := a.BoardMulti(t.Context(), TaskFilter{ProjectID: projectID, Source: "github"})
	if err != nil {
		t.Fatal(err)
	}
	out := map[int64]Card{}
	for _, c := range cards {
		if c.Number == nil {
			t.Fatalf("issue without number: %+v", c)
		}
		if _, dup := out[*c.Number]; dup {
			t.Fatalf("issue #%d shows twice", *c.Number)
		}
		out[*c.Number] = c
	}
	return out
}

func TestRefreshExternalTasksOnlyCaches(t *testing.T) {
	ctx := t.Context()
	store := openAppStore(t)
	proj, _ := demoRepo(t, store)
	a := &Tasks{Store: store}

	src := &stubIssueSource{snaps: []github.IssueSnapshot{{Repo: "org/demo", Open: []github.Issue{issue(10, "open"), issue(11, "open")}, Closed: []github.Issue{issue(12, "closed")}, Complete: true}}}
	if _, err := a.RefreshExternalTasks(ctx, src); err != nil {
		t.Fatal(err)
	}
	cards := cardsByNumber(t, a, proj.ID)
	if len(cards) != 2 || cards[10].ID == "" || cards[11].ID == "" || cards[10].Adopted || cards[11].Adopted {
		t.Fatalf("expected issues 10 and 11 shown unadopted, got %+v", cards)
	}
	if rows, err := store.Tasks().ListAll(ctx, data.Filter{}); err != nil || len(rows) != 0 {
		t.Fatalf("the sync must not create tasks, got %d: %v", len(rows), err)
	}

	// #11 is no longer open and the list is complete: it leaves the cache.
	src.snaps[0].Open = []github.Issue{issue(10, "open")}
	if _, err := a.RefreshExternalTasks(ctx, src); err != nil {
		t.Fatal(err)
	}
	if cards := cardsByNumber(t, a, proj.ID); len(cards) != 1 || cards[10].ID == "" {
		t.Fatalf("expected only #10, got %+v", cards)
	}
	// An incomplete list keeps what it did not see.
	src.snaps[0] = github.IssueSnapshot{Repo: "org/demo", Complete: false}
	if _, err := a.RefreshExternalTasks(ctx, src); err != nil {
		t.Fatal(err)
	}
	if cards := cardsByNumber(t, a, proj.ID); len(cards) != 1 || cards[10].ID == "" {
		t.Fatalf("expected #10 kept, got %+v", cards)
	}
}

func TestAdoptIsIdempotentAndFollowsTheIssue(t *testing.T) {
	ctx := t.Context()
	store := openAppStore(t)
	proj, _ := demoRepo(t, store)
	a := &Tasks{Store: store}
	src := &stubIssueSource{snaps: []github.IssueSnapshot{{Repo: "org/demo", Open: []github.Issue{issue(20, "open")}, Complete: true}}}
	if _, err := a.RefreshExternalTasks(ctx, src); err != nil {
		t.Fatal(err)
	}
	id := data.AdoptedTaskID("github", "I_20")

	// The first write adopts: here, moving it to Ready.
	if _, err := a.Patch(ctx, id, nil, data.Fields{"stage": "ready"}); err != nil {
		t.Fatal(err)
	}
	again, err := a.Adopt(ctx, id)
	if err != nil || again.ID != id || again.Stage != "ready" || again.Title != "Issue 20" {
		t.Fatalf("unexpected adopted task: %+v (%v)", again, err)
	}
	cards := cardsByNumber(t, a, proj.ID)
	if c := cards[20]; !c.Adopted || c.ID != id || c.Column != "ready" {
		t.Fatalf("expected one adopted card in Ready, got %+v", c)
	}

	// Closed on GitHub: the adopted task keeps its cache row and moves to Done.
	src.snaps[0] = github.IssueSnapshot{Repo: "org/demo", Closed: []github.Issue{issue(20, "closed")}, Complete: true}
	if _, err := a.RefreshExternalTasks(ctx, src); err != nil {
		t.Fatal(err)
	}
	if c := cardsByNumber(t, a, proj.ID)[20]; c.Column != "done" {
		t.Fatalf("expected the closed issue in Done, got %q", c.Column)
	}
}

func TestDetectIssueLinksAttachesToInternalTask(t *testing.T) {
	ctx := t.Context()
	store := openAppStore(t)
	proj, repo := demoRepo(t, store)
	a := &Tasks{Store: store}
	task, err := store.Tasks().Create(ctx, data.Task{ProjectID: &proj.ID, RepositoryID: &repo.ID, Title: "Dory task"})
	if err != nil {
		t.Fatal(err)
	}
	th, err := store.Threads().Create(ctx, data.Thread{NodeID: "n1", ProjectID: &proj.ID, TaskID: &task.ID, Provider: "claude", Branch: "feat/30-x"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.ThreadPulls().Link(ctx, th.ID, repo.ID, 31, th.Branch, "mcp"); err != nil {
		t.Fatal(err)
	}
	iss := issue(30, "open")
	iss.Pulls = []github.Ref{{Number: 31}}
	if _, err := a.RefreshExternalTasks(ctx, &stubIssueSource{snaps: []github.IssueSnapshot{{Repo: "org/demo", Open: []github.Issue{iss}, Complete: true}}}); err != nil {
		t.Fatal(err)
	}
	if err := a.DetectIssueLinks(ctx, "n1"); err != nil {
		t.Fatal(err)
	}
	cards := cardsByNumber(t, a, proj.ID)
	if c := cards[30]; c.ID != task.ID || !c.Adopted || c.Title != "Issue 30" {
		t.Fatalf("expected the issue shown as the Dory task, got %+v", c)
	}
}

func TestArchiveImportedTasks(t *testing.T) {
	ctx := t.Context()
	store := openAppStore(t)
	proj, repo := demoRepo(t, store)
	number := int64(5)
	old, err := store.Tasks().Create(ctx, data.Task{Source: "github", ProjectID: &proj.ID, RepositoryID: &repo.ID, Number: &number})
	if err != nil {
		t.Fatal(err)
	}
	internal, err := store.Tasks().Create(ctx, data.Task{ProjectID: &proj.ID, Title: "keep"})
	if err != nil {
		t.Fatal(err)
	}
	if err := (&Tasks{Store: store}).ArchiveImportedTasks(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Tasks().Get(ctx, old.ID); !errors.Is(err, data.ErrNotFound) {
		t.Fatalf("expected the imported task archived, got %v", err)
	}
	if _, err := store.Tasks().Get(ctx, internal.ID); err != nil {
		t.Fatalf("internal task must stay: %v", err)
	}
}

func TestCreateThreadAdoptsCachedIssue(t *testing.T) {
	ctx := t.Context()
	store := openAppStore(t)
	_, repo := demoRepo(t, store)
	if err := UpsertExternalTaskCache(ctx, store.LocalDB(), repo.ID, "org/demo", issue(30, "open"), "body"); err != nil {
		t.Fatal(err)
	}
	id := data.AdoptedTaskID("github", "I_30")
	peer := &testPeer{}
	s := &Threads{Store: store, Node: "here", Peers: peer, Tasks: &Tasks{Store: store}}
	if _, err := s.Create(ctx, CreateThread{Node: "there", CreateThreadRequest: peerapi.CreateThreadRequest{TaskID: &id, Text: "plan"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Tasks().Get(ctx, id); err != nil {
		t.Fatalf("the cached issue was not adopted: %v", err)
	}
	if peer.in.TaskID == nil || *peer.in.TaskID != id {
		t.Fatalf("peer got task %v, want %s", peer.in.TaskID, id)
	}

	unknown := "missing"
	if _, err := s.Create(ctx, CreateThread{Node: "there", CreateThreadRequest: peerapi.CreateThreadRequest{TaskID: &unknown}}); !errors.Is(err, data.ErrNotFound) {
		t.Fatalf("unknown task: got %v, want not found", err)
	}
}
