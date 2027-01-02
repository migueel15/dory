// Package app coordinates Dory's use cases across storage, runtime and nodes.
package app

import (
	"context"
	"errors"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/domain/threadmode"
	"github.com/migueel15/dory/internal/i18n"
	"github.com/migueel15/dory/internal/mesh/peerapi"
	"github.com/migueel15/dory/internal/runtime"
	"github.com/migueel15/dory/internal/workspace"
)

type Threads struct {
	Store     ThreadStore
	Runtime   ThreadRuntime
	Workspace Workspace
	Settings  NodeSettings
	Peers     PeerClient
	Namer     BranchNamer
	Tasks     TaskAdopter
	Node      string
	DataDir   string
	// Notices tells the user what a new thread could not do, such as pull its
	// branch; nil sends nothing.
	Notices Notices

	lifecycleMu    sync.Mutex
	lifecycleLocks map[string]*sync.Mutex

	prepMu      sync.Mutex
	pendingPrep map[string]*pendingPreparation

	namingMu      sync.Mutex
	pendingNaming map[string]*asyncNamingState
}

type pendingPreparation struct {
	done   chan struct{}
	cancel context.CancelFunc
	err    error
}

func (s *Threads) startPendingPrep(ctx context.Context, id string, fn func(context.Context) error) {
	prepCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), workspace.PrepareTimeout)
	p := &pendingPreparation{done: make(chan struct{}), cancel: cancel}
	s.prepMu.Lock()
	if s.pendingPrep == nil {
		s.pendingPrep = map[string]*pendingPreparation{}
	}
	s.pendingPrep[id] = p
	s.prepMu.Unlock()
	go func() {
		defer close(p.done)
		defer cancel()
		p.err = fn(prepCtx)
		if prepCtx.Err() == context.DeadlineExceeded {
			p.err = errors.New(i18n.Text("turn.preparation_timeout"))
		} else if prepCtx.Err() != nil {
			p.err = prepCtx.Err()
		}
		if p.err != nil {
			log.Printf("threads: prepare workspace %s: %v", id, p.err)
		}
	}()
}

// AwaitPreparation waits for any deferred workspace preparation started during
// Create(defer_start=true) to finish before the first message starts a turn.
func (s *Threads) AwaitPreparation(ctx context.Context, id string) error {
	s.prepMu.Lock()
	p := s.pendingPrep[id]
	s.prepMu.Unlock()
	if p == nil {
		return nil
	}
	select {
	case <-p.done:
		s.prepMu.Lock()
		if s.pendingPrep[id] == p {
			delete(s.pendingPrep, id)
		}
		s.prepMu.Unlock()
		return p.err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// InterruptPreparation also covers the interval between a deferred
// creation and the first send, when the runtime has no turn to cancel.
func (s *Threads) InterruptPreparation(id string) {
	s.prepMu.Lock()
	defer s.prepMu.Unlock()
	if p := s.pendingPrep[id]; p != nil {
		p.cancel()
	}
}

func (s *Threads) clearPendingPrep(id string) {
	s.prepMu.Lock()
	if p := s.pendingPrep[id]; p != nil {
		p.cancel()
	}
	delete(s.pendingPrep, id)
	s.prepMu.Unlock()
	s.cancelPendingNaming(id)
}

func (s *Threads) lockThread(id string) func() {
	s.lifecycleMu.Lock()
	if s.lifecycleLocks == nil {
		s.lifecycleLocks = map[string]*sync.Mutex{}
	}
	mu := s.lifecycleLocks[id]
	if mu == nil {
		mu = &sync.Mutex{}
		s.lifecycleLocks[id] = mu
	}
	s.lifecycleMu.Unlock()
	mu.Lock()
	return mu.Unlock
}

type Notices interface {
	Emit(ctx context.Context, kind, subject, stamp, body, url string)
}

type RepositoryStore interface {
	ProjectPath(context.Context, string) (string, error)
	ProjectRepository(context.Context, string) (string, error)
	RepositoryPath(context.Context, string) (string, error)
}

type ThreadStore interface {
	RepositoryStore
	ProjectSlug(context.Context, string) (string, error)
	Thread(context.Context, string) (data.Thread, error)
	ThreadIncludingArchived(context.Context, string) (data.Thread, error)
	ChildThreads(context.Context, string, bool) ([]data.Thread, error)
	AssignedCrewThreads(context.Context, string, bool) ([]data.Thread, error)
	CrewThreads(context.Context, string, bool) ([]data.Thread, error)
	SideThreads(context.Context, string, bool) ([]data.Thread, error)
	ArchiveThread(context.Context, string) error
	PatchThread(context.Context, string, data.Fields) (data.Thread, error)
	PurgeThreads(context.Context, []string) error
}

type ThreadRuntime interface {
	Worktrees(context.Context) ([]runtime.ThreadWorktree, error)
	ResolveSettings(context.Context, data.Thread, *runtime.ThreadSettings) error
	Register(context.Context, data.Thread, string, string) (data.Thread, error)
	RegisterExternal(context.Context, data.Thread, runtime.External) (data.Thread, error)
	RebindWorkspace(context.Context, string, string, string, string) error
	Send(context.Context, string, string, ...runtime.Attachment) error
	SendAsync(context.Context, string, string, func(context.Context) error, ...runtime.Attachment) error
	Dir(context.Context, string) (string, error)
	WorktreeUse(context.Context, string, string) (runtime.WorktreeUse, error)
	CanSpawn(context.Context, data.Thread) error
	RecordDelegation(context.Context, string, string, string, string) (runtime.Delegation, error)
	CancelOpenDelegations(context.Context, string, string) error
	Interrupt(context.Context, string) error
	CloseThread(string)
	DropSnapshots(context.Context, string)
	TrimArchivedEvents(context.Context, string) error
	Remove(context.Context, string, bool) error
	Running(string) bool
	FixSideContext(context.Context, data.Thread, string) error
	HasUserMessage(context.Context, string) (bool, error)
}

type Workspace interface {
	Worktrees(context.Context, string) []workspace.Worktree
	DefaultBranch(context.Context, string) string
	BranchExists(context.Context, string, string) bool
	SwitchBranch(context.Context, string, string) error
	AddWorktree(context.Context, string, string, string, string, bool) (workspace.WorktreeResult, error)
	CopyIncluded(context.Context, string, string) (workspace.CopyResult, error)
	RemoveWorktree(context.Context, string, bool) error
	DeleteBranch(context.Context, string, string) error
	Pull(context.Context, string, string) error
}

type NodeSettings interface {
	ThreadSettings() ThreadSettings
}

type ThreadSettings struct {
	DefaultModel, FallbackModel, ChatModel, TitleModel       ModelChoice
	DefaultWorkspace, WorktreeRoot, BranchMode, BranchNaming string
	SyncBase, AutoPull, RemoveWorktreeOnArchive              bool
	RemoveWorktreeOnMerge                                    bool
	IncludeIgnored                                           bool
}

type ModelChoice struct{ Provider, Model, Effort string }

type PeerClient interface {
	CreateThread(context.Context, string, peerapi.CreateThreadRequest) (peerapi.CreateThreadResponse, error)
	ArchiveThread(context.Context, string, string, bool) error
	SendMessage(context.Context, string, string, peerapi.SendMessageRequest) error
}

type CreateThread struct {
	Node string
	// Side makes the new thread a side chat of this one: it shares its folder.
	Side *data.Thread
	peerapi.CreateThreadRequest
}

// Create prepares the workspace before publishing the thread.
func (s *Threads) Create(ctx context.Context, in CreateThread) (data.Thread, error) {
	if in.Node == "" || in.Node == "local" {
		in.Node = s.Node
	}
	// A card of a GitHub issue nobody adopted carries its cache id; the thread
	// needs a task row to reference.
	if in.TaskID != nil && *in.TaskID != "" && s.Tasks != nil {
		task, err := s.Tasks.Adopt(ctx, *in.TaskID)
		if err != nil {
			return data.Thread{}, err
		}
		in.TaskID = &task.ID
	}
	if in.Node != s.Node {
		return s.createRemote(ctx, in)
	}
	id := data.NewThreadID()
	if in.ThreadID != "" {
		if !data.ValidThreadID(in.ThreadID) {
			return data.Thread{}, apperr.New(apperr.Invalid, "thread_id must be a UUID")
		}
		// The first message takes the same id, so a repeated request sends it
		// only when the previous one did not get that far.
		ctx = runtime.WithMessageID(ctx, in.ThreadID)
		if t, err := s.Store.ThreadIncludingArchived(ctx, in.ThreadID); err == nil {
			if t.ArchivedAt != nil || in.DeferStart || strings.TrimSpace(in.Text) == "" {
				return t, nil
			}
			return t, s.sendInitial(ctx, t, in.Text, nil)
		}
		id = in.ThreadID
	}
	mode, err := resolveMode(in)
	if err != nil {
		return data.Thread{}, err
	}
	profile := threadmode.ProfileFor(mode)
	repo := ""
	var repositoryID string
	if profile.Workspace {
		if repositoryID, repo, err = RepositoryCheckout(ctx, s.Store, in.ProjectID, in.RepositoryID); err != nil {
			return data.Thread{}, err
		}
	} else {
		if err := rejectWorkspace(in); err != nil {
			return data.Thread{}, err
		}
		// A chat lives outside any repository: drop everything that would
		// pull it into a workspace.
		in.ProjectID = nil
		in.RepositoryID, in.Branch, in.BaseBranch, in.WorktreePath = "", "", "", ""
		in.Worktree = nil
	}
	if !in.Captain && strings.HasPrefix(in.Text, "/captain ") {
		in.Captain = true
		in.Text = strings.TrimPrefix(in.Text, "/captain ")
	}
	if in.Captain {
		if in.ParentID != nil {
			return data.Thread{}, data.ErrInvalid.Msgf("a subagent thread cannot be a captain")
		}
		if in.Side != nil {
			return data.Thread{}, data.ErrInvalid.Msgf("a side chat cannot be a captain")
		}
	}
	defaults := s.Settings.ThreadSettings()
	kind := "implement"
	if in.Kind == "plan" {
		kind = "plan"
	}
	t := data.Thread{
		ID: id, NodeID: s.Node, ProjectID: in.ProjectID, TaskID: in.TaskID,
		ParentID: in.ParentID, OriginID: in.OriginID, Title: in.Title, Kind: kind, Branch: in.Branch,
		Mode: string(mode),
	}
	if in.Captain {
		promoted := time.Now().UTC().Format(time.RFC3339Nano)
		t.CaptainPromotedAt = &promoted
	}
	if in.CaptainID != nil && *in.CaptainID != "" {
		t.CaptainID = in.CaptainID
	}
	if in.Side != nil {
		t.SideOf = &in.Side.ID
		if t.Title == "" && strings.TrimSpace(in.Text) == "" {
			t.Title = runtime.DefaultSideTitle
		}
	}
	autoTitle := t.Title == "" && strings.TrimSpace(in.Text) != ""
	if t.Title == "" {
		t.Title = shortTitle(in.Text)
	}
	if t.TaskID != nil {
		at := time.Now().UTC().Format(time.RFC3339Nano)
		t.TaskLinkedAt = &at
	}
	if err := s.resolveSelection(ctx, &t, in, defaults, mode); err != nil {
		return data.Thread{}, err
	}
	// Only an initial turn can wait on beforeStart. Attachment clients create
	// an empty thread and send separately, so its directory must exist at registration.
	hasInitialText := strings.TrimSpace(in.Text) != ""
	prepared := preparedWorkspace{}
	if profile.Workspace && in.Side != nil {
		if prepared.dir, err = s.Runtime.Dir(ctx, in.Side.ID); err != nil {
			return data.Thread{}, err
		}
		t.Branch = in.Side.Branch
		prepared.base = s.worktreeBase(ctx, repo, prepared.dir)
	} else if profile.Workspace {
		if repositoryID == "" && repo != "" {
			prepared, err = s.prepareFolderMode(ctx, &t, in, repo, defaults, hasInitialText)
		} else {
			prepared, err = s.prepareWorkspaceMode(ctx, &t, in, repo, defaults, hasInitialText)
		}
		if err != nil {
			return data.Thread{}, err
		}
	}
	t, err = s.Runtime.Register(ctx, t, prepared.dir, prepared.base)
	if err != nil {
		s.cancelPendingNaming(t.ID)
		return data.Thread{}, errors.Join(err, s.undoWorkspace(ctx, prepared))
	}
	if prepared.naming != nil && prepared.added {
		s.markWorktreeReady(ctx, t.ID, prepared.naming, prepared.dir, prepared.createdBranch)
	}
	if in.Side != nil {
		if err := s.Runtime.FixSideContext(ctx, *in.Side, t.ID); err != nil {
			return data.Thread{}, err
		}
	}
	if autoTitle && defaults.TitleModel.Provider != "" && !prepared.combinedTitle {
		go s.generateTitle(context.WithoutCancel(ctx), t, in.Text, defaults.TitleModel)
	}
	var beforeStart func(context.Context) error
	runAutoPull := profile.Workspace && defaults.AutoPull && in.Side == nil
	if prepared.prepare != nil || (runAutoPull && t.Branch != "" && prepared.dir != "") {
		dir, branch, threadID := prepared.dir, t.Branch, t.ID
		prepare := prepared.prepare
		beforeStart = func(pctx context.Context) error {
			if prepare != nil {
				var err error
				dir, branch, err = prepare(pctx)
				if err != nil {
					return err
				}
			}
			if runAutoPull && branch != "" && dir != "" && pctx.Err() == nil {
				if err := s.Workspace.Pull(pctx, dir, branch); errors.Is(err, workspace.ErrDirtyWorktree) {
					if s.Notices != nil {
						s.Notices.Emit(pctx, "branch.not_synced", threadID, "", i18n.Textf("push.branch.not_synced.body", branch), "/threads/"+threadID)
					}
				} else if err != nil {
					log.Printf("threads: auto-pull %s: %v", branch, err)
				}
			}
			return nil
		}
	}
	if !hasInitialText {
		if beforeStart != nil {
			go func() {
				if err := beforeStart(context.WithoutCancel(ctx)); err != nil {
					log.Printf("threads: prepare workspace %s: %v", t.ID, err)
				}
			}()
		}
		return t, nil
	}
	if in.DeferStart {
		if beforeStart != nil {
			s.startPendingPrep(ctx, t.ID, beforeStart)
		}
		return t, nil
	}
	return t, s.sendInitial(ctx, t, in.Text, beforeStart)
}

func (s *Threads) createRemote(ctx context.Context, in CreateThread) (data.Thread, error) {
	if s.Peers == nil {
		return data.Thread{}, apperr.New(apperr.NodeOffline, "the node is not connected")
	}
	out, err := s.Peers.CreateThread(ctx, in.Node, in.CreateThreadRequest)
	if out.Thread != nil {
		return *out.Thread, err
	}
	if e := apperr.As(err); e != nil && e.Code == apperr.ThreadCreatedSendFailed {
		out.ThreadID, _ = e.Params["thread_id"].(string)
	}
	return data.Thread{ID: out.ThreadID, NodeID: in.Node}, err
}

// resolveMode picks the mode of a new thread: an explicit one wins, then the
// mode of the inherited thread and, with neither, Code.
func resolveMode(in CreateThread) (threadmode.Mode, error) {
	if value := strings.TrimSpace(in.Mode); value != "" {
		mode, err := threadmode.Parse(value)
		if err != nil {
			return "", data.ErrInvalid.Msgf("%v", err)
		}
		return mode, nil
	}
	if in.Inherit != nil {
		return threadmode.Of(in.Inherit.Mode), nil
	}
	return threadmode.Code, nil
}

// rejectWorkspace refuses a chat that asks for a workspace explicitly.
func rejectWorkspace(in CreateThread) error {
	switch {
	case in.RepositoryID != "":
		return data.ErrInvalid.Msgf("a chat thread cannot use a repository")
	case in.Branch != "":
		return data.ErrInvalid.Msgf("a chat thread cannot use a branch")
	case in.BaseBranch != "":
		return data.ErrInvalid.Msgf("a chat thread cannot use a base branch")
	case in.WorktreePath != "":
		return data.ErrInvalid.Msgf("a chat thread cannot use a worktree path")
	case in.Worktree != nil:
		return data.ErrInvalid.Msgf("a chat thread cannot use a worktree")
	}
	return nil
}

// SetMode checks the mode of an existing thread against an update. A thread
// never changes mode once created.
func (s *Threads) SetMode(ctx context.Context, id, mode string) (data.Thread, error) {
	t, err := s.Store.Thread(ctx, id)
	if err != nil {
		return data.Thread{}, err
	}
	m, err := threadmode.Parse(strings.TrimSpace(mode))
	if err != nil {
		return data.Thread{}, data.ErrInvalid.Msgf("%v", err)
	}
	if m != threadmode.Of(t.Mode) {
		return data.Thread{}, data.ErrInvalid.Msgf("a thread cannot change its mode")
	}
	return t, nil
}

func (s *Threads) resolveSelection(ctx context.Context, t *data.Thread, in CreateThread, defaults ThreadSettings, mode threadmode.Mode) error {
	choice := defaults.DefaultModel
	if mode == threadmode.Chat && defaults.ChatModel.Provider != "" {
		choice = defaults.ChatModel
	}
	if in.Inherit != nil && in.Inherit.Provider != "" {
		choice = ModelChoice{in.Inherit.Provider, in.Inherit.Model, in.Inherit.Effort}
		t.RuntimeMode = in.Inherit.RuntimeMode
	}
	if in.RuntimeMode != "" {
		t.RuntimeMode = in.RuntimeMode
	}
	if provider := strings.ToLower(strings.TrimSpace(in.Provider)); provider != "" && provider != choice.Provider {
		if in.Inherit != nil && in.Inherit.Provider != "" && in.Model == "" {
			return data.ErrInvalid.Msgf("choose a model for provider %s; use list_models", provider)
		}
		choice = ModelChoice{Provider: provider}
	}
	if in.Model != "" {
		if in.Model != choice.Model {
			choice.Effort = ""
		}
		choice.Model = in.Model
	}
	if in.Effort != "" {
		choice.Effort = in.Effort
	}
	err := s.applySelection(ctx, t, choice)
	fallback := defaults.FallbackModel
	if e := apperr.As(err); e != nil && e.Code == apperr.ProviderUnavailable && fallback.Provider != "" && fallback.Provider != choice.Provider {
		return s.applySelection(ctx, t, fallback)
	}
	return err
}

func (s *Threads) applySelection(ctx context.Context, t *data.Thread, choice ModelChoice) error {
	settings := runtime.ThreadSettings{Provider: &choice.Provider}
	if choice.Model != "" {
		settings.Model = &choice.Model
	}
	if choice.Effort != "" {
		settings.Effort = &choice.Effort
	}
	if err := s.Runtime.ResolveSettings(ctx, *t, &settings); err != nil {
		return err
	}
	t.Provider, t.Model, t.Effort = *settings.Provider, choice.Model, choice.Effort
	if settings.Model != nil {
		t.Model = *settings.Model
	}
	if settings.Effort != nil {
		t.Effort = *settings.Effort
	}
	return nil
}

func (s *Threads) sendInitial(ctx context.Context, t data.Thread, text string, beforeStart func(context.Context) error) error {
	if strings.TrimSpace(text) == "" {
		return nil
	}
	var err error
	if t.NodeID == s.Node {
		err = s.Runtime.SendAsync(ctx, t.ID, text, beforeStart)
	} else {
		err = s.Peers.SendMessage(ctx, t.NodeID, t.ID, peerapi.SendMessageRequest{Text: text})
	}
	return createdError(t, err)
}

func createdError(t data.Thread, err error) error {
	if err == nil {
		return nil
	}
	return apperr.Wrap(apperr.ThreadCreatedSendFailed, err, "the thread was created but its first message could not be sent").With("thread_id", t.ID)
}

// ShortTitle is the title of a thread named after its first message.
func ShortTitle(text string) string { return shortTitle(text) }

func shortTitle(text string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
	if r := []rune(line); len(r) > 60 {
		line = string(r[:59]) + "…"
	}
	if line == "" {
		return "Nuevo hilo"
	}
	return line
}
