package runtime

import (
	"context"
	"fmt"
	"strings"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/domain/cycle"
	"github.com/migueel15/dory/internal/domain/threadmode"
	"github.com/migueel15/dory/internal/github"
)

// threadSessionState is the thread card of one session. static is captured on
// the first turn and never changes, so the system prompt cache stays warm;
// dynamic is the last snapshot injected into the user message.
type threadSessionState struct {
	session             string
	static              string
	dynamic             string
	captainInstructions string
	crewInstructions    string
}

func (m *Manager) resetThreadState(id string) {
	m.threadStateMu.Lock()
	delete(m.threadStates, id)
	m.threadStateMu.Unlock()
}

// applyThreadState keeps Turn.Instructions static for the whole session and
// delivers the mutable thread state as a user-message delta only when it
// changed. The first turn gets <thread_state>; later changes get
// <thread_state_update>, and unchanged turns get nothing. It returns a commit
// function that records the snapshot once the harness has actually started;
// if starting fails, the state stays as it was so the retry sends it again.
func (m *Manager) applyThreadState(ctx context.Context, t data.Thread, turn *Turn) func() {
	if m.store == nil {
		return func() {}
	}
	m.threadStateMu.Lock()
	var st *threadSessionState
	var current threadSessionState
	if m.threadStates != nil {
		st = m.threadStates[t.ID]
	}
	if st != nil {
		current = *st
	}
	m.threadStateMu.Unlock()
	existed := st != nil
	newSession := !existed ||
		turn.Session == "" ||
		(current.session != "" && current.session != turn.Session)
	next := current
	if newSession {
		next = threadSessionState{session: turn.Session, static: m.staticThreadContext(ctx, t, turn.Dir)}
	}
	if turn.Session != "" && next.session == "" {
		next.session = turn.Session
	}
	if next.static != "" {
		turn.Instructions += "\n\n" + next.static
	}
	if strings.HasPrefix(strings.TrimSpace(turn.Text), "/") {
		return func() {}
	}
	capInst := ""
	crewInst := ""
	if IsCaptain(t) {
		capInst = strings.TrimSpace(t.CaptainInstructions)
		crewInst = strings.TrimSpace(t.CaptainCrewInstructions)
	} else if cap, ok := m.owningCaptain(ctx, t); ok {
		crewInst = strings.TrimSpace(cap.CaptainCrewInstructions)
	}
	dynamic, noticeCount := m.dynamicThreadContextWithNotices(ctx, t, turn.Dir, next.static)
	if newSession {
		if dynamic != "" {
			turn.Text = threadStateBlock("thread_state", dynamic) + turn.Text
		}
		next.dynamic = dynamic
		next.captainInstructions = capInst
		next.crewInstructions = crewInst
	} else {
		if dynamic != current.dynamic {
			body := dynamic
			if body == "" {
				body = "- No active artifacts or linked task."
			}
			turn.Text = threadStateBlock("thread_state_update", body) + turn.Text
			next.dynamic = dynamic
		}
		if IsCaptain(t) && (capInst != current.captainInstructions || crewInst != current.crewInstructions) {
			var parts []string
			if capInst != current.captainInstructions {
				if capInst == "" {
					parts = append(parts, "Captain instructions cleared.")
				} else {
					parts = append(parts, "## Captain instructions (this captain)\n"+capInst)
				}
			}
			if crewInst != current.crewInstructions {
				if crewInst == "" {
					parts = append(parts, "Crew instructions cleared.")
				} else {
					parts = append(parts, "## Crew instructions (inherited by your team)\n"+crewInst)
				}
			}
			turn.Text = threadStateBlock("captain_instructions_update", strings.Join(parts, "\n\n")) + turn.Text
			next.captainInstructions = capInst
			next.crewInstructions = crewInst
		} else if !IsCaptain(t) && crewInst != current.crewInstructions {
			body := crewInst
			if body == "" {
				body = "Team instructions cleared."
			}
			turn.Text = threadStateBlock("team_instructions_update", body) + turn.Text
			next.crewInstructions = crewInst
		}
	}
	return func() {
		if noticeCount > 0 {
			m.clearCaptainNotices(ctx, t.ID, noticeCount)
		}
		m.threadStateMu.Lock()
		defer m.threadStateMu.Unlock()
		if existed {
			if m.threadStates == nil || m.threadStates[t.ID] != st {
				return
			}
			*st = next
			return
		}
		if m.threadStates == nil {
			m.threadStates = map[string]*threadSessionState{}
		}
		if m.threadStates[t.ID] != nil {
			return
		}
		saved := next
		m.threadStates[t.ID] = &saved
	}
}

func threadStateBlock(tag, body string) string {
	return "<" + tag + ">\n" + body + "\n</" + tag + ">\n\n"
}

// staticThreadContext is the immutable part of the thread card: the data that
// identifies the thread, its mode, folder, project and repository for its
// whole session. It travels in Turn.Instructions so every harness caches it.
func (m *Manager) staticThreadContext(ctx context.Context, t data.Thread, dir string) string {
	if m.store == nil {
		return ""
	}
	lines := []string{"## This thread", fmt.Sprintf("- Thread %s, node %s.", t.ID, m.node)}
	if IsCaptain(t) {
		lines = append(lines, "- Role: Captain (orchestrator of crew threads; communicate with the user via captain_message_user).")
	}
	if t.CaptainID != nil && *t.CaptainID != "" {
		lines = append(lines, fmt.Sprintf("- Managed by captain %s.", *t.CaptainID))
	}
	if t.SideOf != nil {
		lines = append(lines, m.sideCard(ctx, t)...)
	}
	if !threadmode.ProfileFor(threadmode.Of(t.Mode)).Workspace {
		// A chat thread has no folder, branch, project or task: only its
		// artifacts are part of its mutable context.
		lines = append(lines, "- Chat mode: general conversation.")
		return strings.Join(lines, "\n")
	}
	if dir != "" {
		lines = append(lines, "- Folder "+dir+".")
	}
	var task *data.Task
	if t.TaskID != nil {
		if got, err := m.store.Tasks().Get(ctx, *t.TaskID); err == nil {
			task = &got
		}
	}
	projectID := ""
	if t.ProjectID != nil {
		projectID = *t.ProjectID
	} else if task != nil && task.ProjectID != nil {
		projectID = *task.ProjectID
	}
	if projectID != "" {
		if p, err := m.store.Projects().Get(ctx, projectID); err == nil {
			lines = append(lines, fmt.Sprintf("- Project %s (id %s).", p.Slug, p.ID))
		}
		if r, ok := m.threadRepository(ctx, projectID, task); ok {
			lines = append(lines, fmt.Sprintf("- Repository %s, default branch %s.", r.RemoteURL, r.DefaultBranch))
		}
	} else {
		lines = append(lines, "- No project: call session_start if the work needs one.")
	}
	return strings.Join(lines, "\n")
}

// dynamicThreadContext is the mutable part of the thread card: branch, linked
// artifacts, PRs of the current cycle and the linked task with its stage. It
// never goes into the system prompt; it is injected into the user message as
// a delta when it changes.
func (m *Manager) dynamicThreadContext(ctx context.Context, t data.Thread, dir string) string {
	return m.dynamicThreadContextForStatic(ctx, t, dir, "")
}

// dynamicThreadContextForStatic also adds the project and repository when the
// session began without one (its static card says "No project") and the
// thread has gained a project since, so the cached static card stays intact.
func (m *Manager) dynamicThreadContextForStatic(ctx context.Context, t data.Thread, dir, static string) string {
	dynamic, _ := m.dynamicThreadContextWithNotices(ctx, t, dir, static)
	return dynamic
}

func (m *Manager) dynamicThreadContextWithNotices(ctx context.Context, t data.Thread, dir, static string) (string, int) {
	if m.store == nil {
		return "", 0
	}
	var lines []string
	var noticeCount int
	if IsCaptain(t) {
		if crew, err := m.store.CrewThreads(ctx, t.ID, false); err == nil && len(crew) > 0 {
			lines = append(lines, fmt.Sprintf("- Active crew (%d):", len(crew)))
			for _, member := range crew {
				lines = append(lines, fmt.Sprintf("  - %s: %s", member.ID, member.Title))
			}
		}
		notices := m.peekCaptainNotices(ctx, t.ID)
		noticeCount = len(notices)
		if noticeCount > 0 {
			lines = append(lines, fmt.Sprintf("- Pending captain notices (%d):", noticeCount))
			for _, n := range notices {
				entry := fmt.Sprintf("  - [%s] %s (%s)", n.Kind, n.Title, n.ThreadID)
				if n.Text != "" {
					entry += ": " + n.Text
				}
				lines = append(lines, entry)
			}
		}
	}
	if !threadmode.ProfileFor(threadmode.Of(t.Mode)).Workspace {
		// A chat thread has no folder, branch, project or task: only its
		// artifacts are part of its mutable context.
		lines = append(lines, m.threadArtifacts(ctx, t.ID)...)
		return strings.Join(lines, "\n"), noticeCount
	}
	var task *data.Task
	if t.TaskID != nil {
		if got, err := m.store.Tasks().Get(ctx, *t.TaskID); err == nil {
			task = &got
		}
	}
	projectID := ""
	if t.ProjectID != nil {
		projectID = *t.ProjectID
	} else if task != nil && task.ProjectID != nil {
		projectID = *task.ProjectID
	}
	if t.Branch != "" {
		if m.BranchRenamePending != nil && m.BranchRenamePending(t.ID) {
			lines = append(lines, "- Branch "+t.Branch+" (provisional: automatic rename in progress; check current git branch before pushing or opening a PR).")
		} else {
			lines = append(lines, "- Branch "+t.Branch+".")
		}
	}
	if projectID != "" && strings.Contains(static, "No project") {
		if p, err := m.store.Projects().Get(ctx, projectID); err == nil {
			lines = append(lines, fmt.Sprintf("- Project %s (id %s).", p.Slug, p.ID))
		}
		if r, ok := m.threadRepository(ctx, projectID, task); ok {
			lines = append(lines, fmt.Sprintf("- Repository %s, default branch %s.", r.RemoteURL, r.DefaultBranch))
		}
	}
	lines = append(lines, m.threadArtifacts(ctx, t.ID)...)
	if pulls, err := m.store.ThreadPulls().ListByThread(ctx, t.ID); err == nil && len(pulls) > 0 {
		names := make(map[string]string)
		var refs []string
		for _, p := range pulls {
			if !cycle.Current(t.CycleStartedAt, p.CreatedAt, "") {
				continue
			}
			name, ok := names[p.RepositoryID]
			if !ok {
				if r, err := m.store.Repositories().Get(ctx, p.RepositoryID); err == nil {
					name, _ = github.ParseRemote(r.RemoteURL)
				}
				if name == "" {
					name = p.RepositoryID
				}
				names[p.RepositoryID] = name
			}
			refs = append(refs, fmt.Sprintf("%s#%d", name, p.Number))
		}
		if len(refs) > 0 {
			lines = append(lines, "- PRs linked in this thread cycle: "+strings.Join(refs, ", ")+".")
		}
	}
	if task == nil {
		lines = append(lines, "- No task linked. When the work needs one, search for it, then ensure_thread_task.")
		return strings.Join(lines, "\n"), noticeCount
	}
	line := fmt.Sprintf("- Task %s: %s. Stage %s", task.ID, task.Title, task.Stage)
	if task.Number != nil {
		line += fmt.Sprintf(", issue #%d", *task.Number)
	} else if task.IssueNumber != nil {
		line += fmt.Sprintf(", issue #%d", *task.IssueNumber)
	}
	lines = append(lines, line+". Read its description and plan with get_task when you need them.")
	return strings.Join(lines, "\n"), noticeCount
}

// threadArtifacts names the artifacts linked to a thread, so the agent knows
// what the user refers to.
func (m *Manager) threadArtifacts(ctx context.Context, threadID string) []string {
	links, err := m.store.ArtifactLinks().List(ctx, data.Filter{Fields: map[string]any{"thread_id": threadID}, Limit: 20})
	if err != nil {
		return nil
	}
	var lines []string
	for _, l := range links {
		if a, err := m.store.Artifacts().Get(ctx, l.ArtifactID); err == nil {
			line := fmt.Sprintf("- Artifact %s (%s): %s", a.ID, a.Kind, a.Title)
			if isDefaultArtifactTitle(a.Title) {
				line += " (untitled: set a descriptive title when writing or editing it)"
			}
			lines = append(lines, line+".")
		}
	}
	return lines
}

func isDefaultArtifactTitle(title string) bool {
	switch strings.ToLower(strings.TrimSpace(title)) {
	case "sin título", "documento sin título":
		return true
	default:
		return false
	}
}

// threadRepository is the task's repository, or the project's only one.
func (m *Manager) threadRepository(ctx context.Context, projectID string, task *data.Task) (data.Repository, bool) {
	if task != nil && task.RepositoryID != nil {
		r, err := m.store.Repositories().Get(ctx, *task.RepositoryID)
		return r, err == nil
	}
	repos, err := m.store.Repositories().List(ctx, data.Filter{Fields: map[string]any{"project_id": projectID}, Limit: 2})
	if err != nil || len(repos) != 1 {
		return data.Repository{}, false
	}
	return repos[0], true
}
