package app

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/mesh/peerapi"
	"github.com/migueel15/dory/internal/runtime"
	"github.com/migueel15/dory/internal/workspace"
)

type testStore struct {
	ThreadStore
	parent  data.Thread
	patched map[string]data.Fields
}

func (s testStore) Thread(_ context.Context, id string) (data.Thread, error) {
	if s.parent.ID != "" && s.parent.ID != id {
		return data.Thread{}, data.ErrNotFound
	}
	return s.parent, nil
}
func (s testStore) ThreadIncludingArchived(_ context.Context, id string) (data.Thread, error) {
	if s.parent.ID != "" && s.parent.ID == id {
		return s.parent, nil
	}
	return data.Thread{}, data.ErrNotFound
}

func (testStore) ProjectPath(context.Context, string) (string, error)    { return "", nil }
func (testStore) RepositoryPath(context.Context, string) (string, error) { return "/repo", nil }
func (s testStore) PatchThread(_ context.Context, id string, fields data.Fields) (data.Thread, error) {
	if s.patched != nil {
		s.patched[id] = fields
	}
	return data.Thread{ID: id}, nil
}

type testSettings struct{ settings ThreadSettings }

func (s testSettings) ThreadSettings() ThreadSettings { return s.settings }

type testRuntime struct {
	ThreadRuntime
	resolutions      []string
	resolve          func(string) error
	saved            []data.Thread
	dir              string
	reboundDir       string
	rebindErr        error
	registerErr      error
	sendErr          error
	sentTo, sentText string
	delegated        bool
	deferBeforeStart bool
	lastBeforeStart  func(context.Context) error
}

func (r *testRuntime) ResolveSettings(_ context.Context, _ data.Thread, s *runtime.ThreadSettings) error {
	r.resolutions = append(r.resolutions, *s.Provider)
	if r.resolve != nil {
		return r.resolve(*s.Provider)
	}
	return nil
}

func (r *testRuntime) Register(_ context.Context, th data.Thread, dir, _ string) (data.Thread, error) {
	r.saved, r.dir = append(r.saved, th), dir
	return th, r.registerErr
}

func (r *testRuntime) RebindWorkspace(_ context.Context, _, _, dir, _ string) error {
	r.reboundDir = dir
	return r.rebindErr
}

func (r *testRuntime) Send(_ context.Context, id, text string, _ ...runtime.Attachment) error {
	r.sentTo, r.sentText = id, text
	return r.sendErr
}

func (r *testRuntime) SendAsync(ctx context.Context, _, _ string, beforeStart func(context.Context) error, _ ...runtime.Attachment) error {
	r.lastBeforeStart = beforeStart
	if beforeStart != nil && !r.deferBeforeStart {
		if err := beforeStart(ctx); err != nil {
			return err
		}
	}
	return r.sendErr
}

func (*testRuntime) Dir(context.Context, string) (string, error) { return "/parent", nil }

func (*testRuntime) WorktreeUse(context.Context, string, string) (runtime.WorktreeUse, error) {
	return runtime.WorktreeUse{BaseBranch: "main"}, nil
}

func (*testRuntime) CanSpawn(context.Context, data.Thread) error { return nil }

func (r *testRuntime) RecordDelegation(_ context.Context, parent, child, node, title string) (runtime.Delegation, error) {
	r.delegated = true
	return runtime.Delegation{ParentThreadID: parent, ChildThreadID: child, ChildNodeID: node, Title: title}, nil
}

type testWorkspace struct {
	Workspace
	addError                 error
	createdBranch            bool
	added, removed, deleted  string
	forced, cleanupCancelled bool
	worktrees                []workspace.Worktree
	copied                   []string
	copyErr                  error
}

func (w *testWorkspace) Worktrees(context.Context, string) []workspace.Worktree { return w.worktrees }

func (w *testWorkspace) AddWorktree(_ context.Context, _, dir, _, _ string, _ bool) (workspace.WorktreeResult, error) {
	w.added = dir
	return workspace.WorktreeResult{CreatedBranch: w.createdBranch}, w.addError
}

func (w *testWorkspace) CopyIncluded(_ context.Context, _, dir string) (workspace.CopyResult, error) {
	w.copied = append(w.copied, dir)
	return workspace.CopyResult{}, w.copyErr
}

func (w *testWorkspace) RemoveWorktree(ctx context.Context, dir string, force bool) error {
	w.removed, w.forced = dir, force
	w.cleanupCancelled = ctx.Err() != nil
	return nil
}

func (*testWorkspace) BranchExists(context.Context, string, string) bool { return false }

func (*testWorkspace) DefaultBranch(context.Context, string) string { return "" }

func (w *testWorkspace) DeleteBranch(_ context.Context, _, branch string) error {
	w.deleted = branch
	return nil
}

func TestWorktreeFailureDoesNotTryFallback(t *testing.T) {
	gitErr := errors.New("git failed")
	w := &testWorkspace{addError: gitErr}
	r := &testRuntime{}
	s := Threads{Node: "local-id", Store: testStore{}, Workspace: w, Runtime: r,
		Settings: testSettings{ThreadSettings{DefaultModel: ModelChoice{Provider: "codex"}, FallbackModel: ModelChoice{Provider: "claude"}}}}
	yes := true
	th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{RepositoryID: "repo", Worktree: &yes, Branch: "feat/test", Text: "hola"}})
	if !errors.Is(err, gitErr) || th.ID == "" || len(r.saved) != 1 || !reflect.DeepEqual(r.resolutions, []string{"codex"}) || w.added == "" {
		t.Fatalf("thread %+v, error %v, saves %+v, settings %v, worktree %q", th, err, r.saved, r.resolutions, w.added)
	}
}

func TestRebindFailureCompensatesWorktree(t *testing.T) {
	for _, created := range []bool{false, true} {
		r := &testRuntime{rebindErr: context.Canceled}
		w := &testWorkspace{createdBranch: created}
		s := Threads{Node: "local-id", Store: testStore{}, Runtime: r, Workspace: w, Settings: testSettings{}}
		yes := true
		th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{RepositoryID: "repo", Worktree: &yes, Branch: "feat/test", Text: "hola"}})
		if !errors.Is(err, context.Canceled) || th.ID == "" || len(r.saved) != 1 || filepath.Base(w.added) != r.saved[0].ID ||
			w.removed != w.added || !w.forced || w.cleanupCancelled || (w.deleted == "feat/test") != created {
			t.Fatalf("thread %+v, error %v, saves %+v, workspace %+v", th, err, r.saved, w)
		}
	}
}

func TestEmptyThreadPreparesWorktreeBeforeRegistration(t *testing.T) {
	yes := true
	in := CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{
		RepositoryID: "repo", Worktree: &yes, Title: "adjunto", Text: "",
	}}
	w := &testWorkspace{createdBranch: true}
	r := &testRuntime{}
	s := Threads{Node: "local-id", Store: testStore{}, Workspace: w, Runtime: r,
		Settings: testSettings{ThreadSettings{BranchMode: BranchModeSimple}}}
	th, err := s.Create(t.Context(), in)
	if err != nil || len(r.saved) != 1 || th.Branch == "" || r.saved[0].Branch != th.Branch ||
		w.added == "" || r.dir != w.added || r.sentTo != "" {
		t.Fatalf("thread %+v, error %v, runtime %+v, workspace %+v", th, err, r, w)
	}
}

type existingThread struct {
	testStore
	thread data.Thread
}

func (s existingThread) ThreadIncludingArchived(_ context.Context, id string) (data.Thread, error) {
	if s.thread.ID != id {
		return data.Thread{}, sql.ErrNoRows
	}
	return s.thread, nil
}

func TestRepeatedCreateReturnsTheReservedThread(t *testing.T) {
	id := data.NewThreadID()
	in := CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{ThreadID: id, Mode: "chat", Text: "hola"}}
	r := &testRuntime{}
	s := Threads{Node: "local-id", Store: existingThread{}, Runtime: r, Settings: testSettings{}}
	if th, err := s.Create(t.Context(), in); err != nil || th.ID != id || len(r.saved) != 1 {
		t.Fatalf("first: thread %+v, error %v, saved %+v", th, err, r.saved)
	}
	s.Store = existingThread{thread: data.Thread{ID: id, NodeID: "local-id"}}
	if th, err := s.Create(t.Context(), in); err != nil || th.ID != id || len(r.saved) != 1 {
		t.Fatalf("repeated: thread %+v, error %v, saved %+v", th, err, r.saved)
	}
	in.ThreadID = "../otro"
	if _, err := s.Create(t.Context(), in); err == nil {
		t.Fatal("accepted an id that is not a UUID")
	}
}

func TestEmptyThreadWorktreeFailureLeavesNoThread(t *testing.T) {
	yes := true
	gitErr := errors.New("git failed")
	r := &testRuntime{}
	s := Threads{Node: "local-id", Store: testStore{}, Workspace: &testWorkspace{addError: gitErr},
		Runtime: r, Settings: testSettings{}}
	th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{
		RepositoryID: "repo", Worktree: &yes, Branch: "fix/upload", Text: "  ",
	}})
	if !errors.Is(err, gitErr) || th.ID != "" || len(r.saved) != 0 {
		t.Fatalf("thread %+v, error %v, saves %+v", th, err, r.saved)
	}
}

func TestAsyncWorktreeRegistersBeforeAddWorktree(t *testing.T) {
	patched := map[string]data.Fields{}
	w := &testWorkspace{createdBranch: true}
	r := &testRuntime{deferBeforeStart: true}
	s := Threads{Node: "local-id", Store: testStore{patched: patched}, Workspace: w, Runtime: r,
		Settings: testSettings{ThreadSettings{BranchMode: BranchModeSimple}}}
	yes := true
	th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{RepositoryID: "repo", Worktree: &yes, Text: "añadir caché"}})
	if err != nil || th.ID == "" || len(r.saved) != 1 {
		t.Fatalf("thread %+v, error %v, saves %+v", th, err, r.saved)
	}
	if w.added != "" {
		t.Fatalf("AddWorktree ran synchronously before Create returned: %q", w.added)
	}
	if r.lastBeforeStart == nil {
		t.Fatalf("expected beforeStart hook")
	}
	if err := r.lastBeforeStart(t.Context()); err != nil {
		t.Fatalf("beforeStart failed: %v", err)
	}
	if w.added == "" || r.reboundDir != w.added {
		t.Fatalf("worktree %q, rebound %q", w.added, r.reboundDir)
	}
	if patched[th.ID]["branch"] == "" {
		t.Fatalf("expected deferred branch to be patched, got %+v", patched[th.ID])
	}
}

func TestWorktreeIncludeCopiesIgnoredFiles(t *testing.T) {
	w := &testWorkspace{}
	r := &testRuntime{}
	s := Threads{Node: "local-id", Store: testStore{}, Workspace: w, Runtime: r,
		Settings: testSettings{ThreadSettings{IncludeIgnored: true}}}
	yes := true
	th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{RepositoryID: "repo", Worktree: &yes, Branch: "feat/test", Text: "hola"}})
	if err != nil || th.ID == "" || w.added == "" || len(w.copied) != 1 || w.copied[0] != w.added {
		t.Fatalf("thread %+v, error %v, worktree %q, copied %v", th, err, w.added, w.copied)
	}
}

func TestWorktreeIncludeDisabledSkipsCopy(t *testing.T) {
	w := &testWorkspace{}
	s := Threads{Node: "local-id", Store: testStore{}, Workspace: w, Runtime: &testRuntime{},
		Settings: testSettings{}}
	yes := true
	th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{RepositoryID: "repo", Worktree: &yes, Branch: "feat/test", Text: "hola"}})
	if err != nil || th.ID == "" || w.added == "" || len(w.copied) != 0 {
		t.Fatalf("thread %+v, error %v, worktree %q, copied %v", th, err, w.added, w.copied)
	}
}

func TestWorktreeIncludeSkippedForExistingWorktree(t *testing.T) {
	w := &testWorkspace{worktrees: []workspace.Worktree{{Path: "/existing", Branch: "feat/existing"}}}
	r := &testRuntime{}
	s := Threads{Node: "local-id", Store: testStore{}, Workspace: w, Runtime: r,
		Settings: testSettings{ThreadSettings{IncludeIgnored: true}}}
	th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{RepositoryID: "repo", WorktreePath: "/existing"}})
	if err != nil || th.ID == "" || w.added != "" || len(w.copied) != 0 || r.dir != "/existing" {
		t.Fatalf("thread %+v, error %v, worktree %q, copied %v, dir %q", th, err, w.added, w.copied, r.dir)
	}
}

func TestWorktreeIncludeFailureKeepsWorktree(t *testing.T) {
	w := &testWorkspace{copyErr: errors.New("copy failed")}
	s := Threads{Node: "local-id", Store: testStore{}, Workspace: w, Runtime: &testRuntime{},
		Settings: testSettings{ThreadSettings{IncludeIgnored: true}}}
	yes := true
	th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{RepositoryID: "repo", Worktree: &yes, Branch: "feat/test", Text: "hola"}})
	if err != nil || th.ID == "" || w.added == "" || len(w.copied) != 1 || w.removed != "" {
		t.Fatalf("thread %+v, error %v, worktree %q, copied %v, removed %q", th, err, w.added, w.copied, w.removed)
	}
}

func TestFallbackRequiresProviderUnavailable(t *testing.T) {
	for _, tc := range []struct {
		code apperr.Code
		want []string
	}{
		{apperr.ProviderUnavailable, []string{"codex", "claude"}},
		{apperr.Invalid, []string{"codex"}},
	} {
		r := &testRuntime{resolve: func(provider string) error {
			if provider == "codex" {
				return apperr.New(tc.code, "selection failed")
			}
			return nil
		}}
		s := Threads{Runtime: r, Settings: testSettings{ThreadSettings{FallbackModel: ModelChoice{Provider: "claude", Model: "sonnet"}}}}
		th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{Provider: "codex"}})
		if !reflect.DeepEqual(r.resolutions, tc.want) {
			t.Fatalf("code %s resolved %v", tc.code, r.resolutions)
		}
		if tc.code == apperr.ProviderUnavailable && (err != nil || th.Provider != "claude" || th.Model != "sonnet") {
			t.Fatalf("fallback %+v: %v", th, err)
		}
		if tc.code == apperr.Invalid && (err == nil || len(r.saved) != 0) {
			t.Fatalf("invalid selection produced %+v: %v", th, err)
		}
	}
}

func TestSpawnInheritsParentSelectionAndSupportsWorkspaceAndTask(t *testing.T) {
	parentTask := "parent-task"
	otherTask := "other-task"
	parent := data.Thread{ID: "parent", NodeID: "node", Provider: "codex", Model: "gpt", Effort: "high", RuntimeMode: "approval-required", Branch: "feature", TaskID: &parentTask}

	// Default spawn: inherits model/provider/effort, does not inherit parent task or parent folder.
	r := &testRuntime{}
	s := Threads{Node: parent.NodeID, Store: testStore{parent: parent}, Runtime: r, Settings: testSettings{}}
	child, delegation, err := s.Spawn(t.Context(), parent.ID, CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{Text: "Primera línea\nSegunda línea"}})
	if err != nil {
		t.Fatal(err)
	}
	if child.ParentID == nil || *child.ParentID != parent.ID || child.TaskID != nil || child.Provider != parent.Provider || child.Model != parent.Model ||
		child.Effort != parent.Effort || child.RuntimeMode != parent.RuntimeMode || r.dir == "/parent" ||
		delegation.ChildThreadID != child.ID || child.Title != "Primera línea" || !r.delegated {
		t.Fatalf("default child %+v, dir %q, delegation %+v", child, r.dir, delegation)
	}

	// Explicit inherit workspace + independent task.
	r2 := &testRuntime{}
	s2 := Threads{Node: parent.NodeID, Store: testStore{parent: parent}, Runtime: r2, Settings: testSettings{}}
	inherit := false
	child2, _, err := s2.Spawn(t.Context(), parent.ID, CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{
		Text:     "Heredar carpeta",
		Worktree: &inherit,
		TaskID:   &otherTask,
	}})
	if err != nil {
		t.Fatal(err)
	}
	if child2.ParentID == nil || *child2.ParentID != parent.ID || child2.TaskID == nil || *child2.TaskID != otherTask ||
		child2.Branch != parent.Branch || r2.dir != "/parent" {
		t.Fatalf("inherited child %+v, dir %q", child2, r2.dir)
	}
}

func TestSendFailureReturnsRegisteredThread(t *testing.T) {
	sendErr := errors.New("send failed")
	r := &testRuntime{sendErr: sendErr}
	s := Threads{Node: "node", Runtime: r, Settings: testSettings{}}
	th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{Provider: "codex", Text: "hello"}})
	e := apperr.As(err)
	if len(r.saved) != 1 || th.ID != r.saved[0].ID || e == nil || e.Code != apperr.ThreadCreatedSendFailed || e.Params["thread_id"] != th.ID || !errors.Is(err, sendErr) {
		t.Fatalf("thread %+v, error %+v", th, e)
	}
}

type testPeer struct {
	PeerClient
	node string
	in   peerapi.CreateThreadRequest
}

func (p *testPeer) CreateThread(_ context.Context, node string, in peerapi.CreateThreadRequest) (peerapi.CreateThreadResponse, error) {
	p.node, p.in = node, in
	branch := in.Branch
	if branch == "" {
		branch = "dory/remote-task-12345678"
	}
	return peerapi.CreateThreadResponse{ThreadID: "remote-thread", Thread: &data.Thread{ID: "remote-thread", NodeID: node, Provider: "claude", Branch: branch}}, nil
}

func TestCreateChatIgnoresWorkspaceAndUsesChatModel(t *testing.T) {
	project := "project"
	r := &testRuntime{}
	s := Threads{Node: "node", Store: testStore{}, Runtime: r,
		Settings: testSettings{ThreadSettings{
			DefaultModel:     ModelChoice{Provider: "codex", Model: "gpt"},
			DefaultWorkspace: "worktree",
			ChatModel:        ModelChoice{Provider: "chat-provider", Model: "chat-model"},
		}}}
	th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{
		Mode: "chat", ProjectID: &project, Text: "Hola",
	}})
	if err != nil {
		t.Fatal(err)
	}
	if th.Mode != "chat" || th.ProjectID != nil || th.Branch != "" || th.Provider != "chat-provider" || th.Model != "chat-model" {
		t.Fatalf("thread %+v", th)
	}
	if len(r.saved) != 1 || r.dir != "" {
		t.Fatalf("saved %+v, dir %q", r.saved, r.dir)
	}
}

func TestCreateChatFallsBackToDefaultModel(t *testing.T) {
	r := &testRuntime{}
	s := Threads{Node: "node", Store: testStore{}, Runtime: r,
		Settings: testSettings{ThreadSettings{DefaultModel: ModelChoice{Provider: "codex", Model: "gpt"}}}}
	th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{Mode: "chat", Text: "Hola"}})
	if err != nil || th.Provider != "codex" || th.Model != "gpt" {
		t.Fatalf("thread %+v, error %v", th, err)
	}
}

func TestCreateChatRejectsExplicitWorkspace(t *testing.T) {
	yes := true
	for name, req := range map[string]peerapi.CreateThreadRequest{
		"repository":    {Mode: "chat", RepositoryID: "repo"},
		"branch":        {Mode: "chat", Branch: "feat/x"},
		"base branch":   {Mode: "chat", BaseBranch: "main"},
		"worktree path": {Mode: "chat", WorktreePath: "/tmp/wt"},
		"worktree":      {Mode: "chat", Worktree: &yes},
	} {
		t.Run(name, func(t *testing.T) {
			r := &testRuntime{}
			s := Threads{Node: "node", Store: testStore{}, Runtime: r, Settings: testSettings{}}
			th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: req})
			if !errors.Is(err, data.ErrInvalid) || th.ID != "" || len(r.saved) != 0 {
				t.Fatalf("thread %+v, error %v, saves %+v", th, err, r.saved)
			}
		})
	}
}

func TestCreateInheritsParentMode(t *testing.T) {
	r := &testRuntime{}
	s := Threads{Node: "node", Store: testStore{}, Runtime: r,
		Settings: testSettings{ThreadSettings{DefaultModel: ModelChoice{Provider: "codex"}}}}
	parent := &data.Thread{ID: "parent", NodeID: "node", Mode: "chat", Provider: "claude", Model: "sonnet"}
	th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{
		Inherit: parent, Text: "Hola",
	}})
	if err != nil || th.Mode != "chat" || th.Provider != "claude" || th.Model != "sonnet" || r.dir != "" {
		t.Fatalf("thread %+v, error %v, dir %q", th, err, r.dir)
	}
}

func TestSetModeRejectsChanges(t *testing.T) {
	s := Threads{Store: testStore{parent: data.Thread{ID: "thread", Mode: "chat"}}}
	if th, err := s.SetMode(t.Context(), "thread", "chat"); err != nil || th.ID != "thread" {
		t.Fatalf("same mode: thread %+v, error %v", th, err)
	}
	if _, err := s.SetMode(t.Context(), "thread", "code"); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("changed mode: error %v", err)
	}
	if _, err := s.SetMode(t.Context(), "thread", "other"); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("unknown mode: error %v", err)
	}
}

func TestCreateDelegatesUnchangedInputToPeer(t *testing.T) {
	p := &testPeer{}
	s := Threads{Node: "here", Peers: p}
	in := peerapi.CreateThreadRequest{RepositoryID: "remote-repo", Text: "hello", Inherit: &data.Thread{Provider: "codex"}}
	got, err := s.Create(t.Context(), CreateThread{Node: "there", CreateThreadRequest: in})
	if err != nil || got.ID != "remote-thread" || got.Provider != "claude" || p.node != "there" || !reflect.DeepEqual(p.in, in) {
		t.Fatalf("remote thread %+v, error %v, node %q, input %+v", got, err, p.node, p.in)
	}
}

func TestCreateDeferStartPreparesWorkspaceWithoutSending(t *testing.T) {
	r := &testRuntime{}
	ws := &testWorkspace{}
	st := testStore{patched: map[string]data.Fields{}}
	s := Threads{
		Node:      "node",
		Store:     st,
		Runtime:   r,
		Workspace: ws,
		DataDir:   t.TempDir(),
		Settings: testSettings{ThreadSettings{
			DefaultModel:     ModelChoice{Provider: "codex"},
			DefaultWorkspace: "worktree",
			BranchMode:       "title",
		}},
	}
	th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{
		RepositoryID: "repo",
		Text:         "Fix attachment title generation",
		DeferStart:   true,
	}})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if r.sentTo != "" || r.lastBeforeStart != nil {
		t.Fatalf("expected no initial send when DeferStart is true, got sentTo=%q beforeStart=%v", r.sentTo, r.lastBeforeStart != nil)
	}
	if err := s.AwaitPreparation(t.Context(), th.ID); err != nil {
		t.Fatalf("AwaitPreparation: %v", err)
	}
	if ws.added == "" {
		t.Fatalf("expected worktree to be created by deferred preparation")
	}
	branch, _ := st.patched[th.ID]["branch"].(string)
	if branch == "" {
		branch = th.Branch
	}
	if branch == "" || branch == "nuevo-hilo" {
		t.Fatalf("expected branch derived from initial text, got %q", branch)
	}
}
