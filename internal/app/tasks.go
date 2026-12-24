package app

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"sync"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/domain/board"
	"github.com/migueel15/dory/internal/domain/cycle"
	"github.com/migueel15/dory/internal/github"
	"github.com/migueel15/dory/internal/notify"
)

// Tasks coordinates task writes, launches and the local board.
type Tasks struct {
	Store           *data.Store
	Threads         *Threads
	Plans           *Plans
	Node            string
	Providers       []TaskProvider
	ArchiveOnFinish func() bool
	BusyServices    func(string) bool
	GitHub          interface {
		Configured(context.Context) bool
		PullState(context.Context, string, *int64, string) (github.PullStatus, error)
	}

	pullCursor int // owned by the GitHub watcher
	finishing  sync.Mutex
	finishSoon debounce
}

// CardPull is a pull request associated with a task card, either via thread_pulls
// or externally via "Closes #N".
type CardPull struct {
	Repo           string   `json:"repo"`
	RepositoryID   string   `json:"repository_id,omitempty"`
	Number         int      `json:"number"`
	Title          string   `json:"title,omitempty"`
	URL            string   `json:"url,omitempty"`
	State          string   `json:"state"` // draft | open | merged | closed | unknown
	CI             string   `json:"ci,omitempty"`
	CIPending      int      `json:"ci_pending,omitempty"`
	CIFailed       int      `json:"ci_failed,omitempty"`
	Mergeable      string   `json:"mergeable,omitempty"`
	ReviewDecision string   `json:"review_decision,omitempty"`
	ReviewRequests []string `json:"review_requests,omitempty"`
	ThreadIDs      []string `json:"thread_ids,omitempty"`
	External       bool     `json:"external,omitempty"`
	UpdatedAt      string   `json:"updated_at,omitempty"`
}

// Card is the wire representation of a task with its derived board state.
type Card struct {
	ArchivedThreads []data.Thread `json:"archived_threads,omitempty"`
	History         []CardPull    `json:"history,omitempty"`
	ParentTitle     string        `json:"parent_title,omitempty"`
	data.Task
	// Adopted says a Dory task holds the card; an external item that is not
	// adopted shows from this node's cache and becomes a task on its first write.
	Adopted       bool              `json:"adopted"`
	Column        string            `json:"column"`
	Reason        string            `json:"reason,omitempty"`
	Repo          string            `json:"repo,omitempty"`
	URL           string            `json:"url,omitempty"`
	ExternalState string            `json:"external_state,omitempty"`
	StateReason   string            `json:"state_reason,omitempty"`
	Author        string            `json:"author,omitempty"`
	Assignees     []string          `json:"assignees,omitempty"`
	Labels        []string          `json:"labels,omitempty"`
	LabelColors   map[string]string `json:"label_colors,omitempty"`
	Milestone     string            `json:"milestone,omitempty"`
	Comments      int               `json:"comments,omitempty"`
	Threads       []data.Thread     `json:"threads"`
	Pull          *github.Pull      `json:"pull,omitempty"`
	Pulls         []CardPull        `json:"pulls"`
	PRState       string            `json:"pr_state,omitempty"`
	Blockers      []string          `json:"blockers"`
	HasPlan       bool              `json:"has_plan"`
	PlanAccepted  bool              `json:"plan_accepted"`
}

func (a *Tasks) Get(ctx context.Context, id string) (data.Task, error) {
	return a.Store.Tasks().Get(ctx, id)
}

func (a *Tasks) List(ctx context.Context, f data.Filter) ([]data.Task, error) {
	return a.Store.Tasks().ListAll(ctx, f)
}

func (a *Tasks) providers() []TaskProvider {
	if len(a.Providers) > 0 {
		return a.Providers
	}
	return []TaskProvider{
		&InternalProvider{Store: a.Store},
		&GitHubProvider{Store: a.Store},
	}
}

// ProviderFor finds the TaskProvider that owns taskID and returns its UnifiedTask.
func (a *Tasks) ProviderFor(ctx context.Context, taskID string) (TaskProvider, UnifiedTask, error) {
	for _, p := range a.providers() {
		if u, err := p.Get(ctx, taskID); err == nil {
			return p, u, nil
		}
	}
	return nil, UnifiedTask{}, data.ErrNotFound
}

func (a *Tasks) Card(ctx context.Context, id string) (Card, error) {
	_, u, err := a.ProviderFor(ctx, id)
	if err != nil {
		return Card{}, err
	}
	cards, err := a.cardsFromUnified(ctx, []UnifiedTask{u})
	if err != nil {
		return Card{}, err
	}
	return cards[0], nil
}

func (a *Tasks) repositoryNames(ctx context.Context) (map[string]string, error) {
	repos, err := a.Store.Repositories().ListAll(ctx, data.Filter{})
	if err != nil {
		return nil, err
	}
	names := make(map[string]string, len(repos))
	for _, r := range repos {
		names[r.ID], _ = github.ParseRemote(r.RemoteURL)
	}
	return names, nil
}

func taskRepo(t data.Task, names map[string]string) string {
	if t.RepositoryID != nil {
		return names[*t.RepositoryID]
	}
	return ""
}

// BoardMulti returns cards from all enabled task providers (internal + github)
// using only local SQLite tables (no GitHub calls, no N+1 queries).
func (a *Tasks) BoardMulti(ctx context.Context, filter TaskFilter) ([]Card, error) {
	var unified []UnifiedTask
	for _, p := range a.providers() {
		if filter.Source != "" && filter.Source != "all" && p.Source() != filter.Source {
			continue
		}
		list, err := p.List(ctx, filter)
		if err != nil {
			return nil, err
		}
		unified = append(unified, list...)
	}
	cards, err := a.projectCards(ctx, unified, filter)
	if err != nil {
		return nil, err
	}
	if filter.Open {
		filtered := make([]Card, 0, len(cards))
		for _, c := range cards {
			if c.Column != string(board.Done) && c.Column != string(board.Cancelled) {
				filtered = append(filtered, c)
			}
		}
		cards = filtered
	}
	return cards, nil
}

// cards is the board cards of the given tasks, in their order.
func (a *Tasks) cards(ctx context.Context, tasks []data.Task) ([]Card, error) {
	if len(tasks) == 0 {
		return []Card{}, nil
	}
	all, err := a.BoardMulti(ctx, TaskFilter{})
	if err != nil {
		return nil, err
	}
	byID := make(map[string]Card, len(all))
	for _, c := range all {
		byID[c.ID] = c
	}
	out := make([]Card, 0, len(tasks))
	for _, t := range tasks {
		if c, ok := byID[t.ID]; ok {
			out = append(out, c)
		}
	}
	return out, nil
}

func (a *Tasks) cardsFromUnified(ctx context.Context, unified []UnifiedTask) ([]Card, error) {
	return a.projectCards(ctx, unified, TaskFilter{})
}

func (a *Tasks) projectCards(ctx context.Context, unified []UnifiedTask, filter TaskFilter) ([]Card, error) {
	cards := make([]Card, 0, len(unified))
	if len(unified) == 0 && !filter.ByThread {
		return cards, nil
	}
	threads, err := a.Store.Threads().ListAll(ctx, data.Filter{IncludeArchived: !filter.ByThread})
	threads = slices.DeleteFunc(threads, func(t data.Thread) bool { return t.SideOf != nil })
	if err != nil {
		return nil, err
	}
	byTask := map[string][]data.Thread{}
	archived := map[string][]data.Thread{}
	parents := map[string]string{}
	if filter.ByThread {
		tasks := map[string]UnifiedTask{}
		for _, u := range unified {
			tasks[u.ID] = u
		}
		unified = nil
		for _, th := range threads {
			if filter.ProjectID != "" && (th.ProjectID == nil || *th.ProjectID != filter.ProjectID) {
				continue
			}
			u := UnifiedTask{ID: th.ID, Title: th.Title, Source: "internal", ProjectID: th.ProjectID, CreatedAt: th.CreatedAt, UpdatedAt: th.UpdatedAt}
			if th.TaskID != nil {
				if parent, ok := tasks[*th.TaskID]; ok {
					parents[th.ID] = parent.Title
					u.Source = parent.Source
					u.Repo = parent.Repo
				}
			}
			unified = append(unified, u)
			byTask[th.ID] = []data.Thread{th}
		}
	} else {
		for _, t := range threads {
			if t.TaskID != nil {
				if t.ArchivedAt != nil {
					archived[*t.TaskID] = append(archived[*t.TaskID], t)
					continue
				}
				byTask[*t.TaskID] = append(byTask[*t.TaskID], t)
			}
		}
	}
	threadPulls, err := a.Store.ThreadPulls().ListAll(ctx, data.Filter{})
	if err != nil {
		return nil, err
	}
	tpByThread := map[string][]data.ThreadPull{}
	for _, tp := range threadPulls {
		tpByThread[tp.ThreadID] = append(tpByThread[tp.ThreadID], tp)
	}
	names, err := a.repositoryNames(ctx)
	if err != nil {
		return nil, err
	}
	plans, err := a.Store.Plans().ListAll(ctx, data.Filter{})
	if err != nil {
		return nil, err
	}
	withPlan := map[string]bool{}
	planAccepted := map[string]bool{}
	for _, p := range plans {
		withPlan[p.TaskID] = true
		if p.AcceptedAt != nil {
			planAccepted[p.TaskID] = true
		}
	}
	deps, err := a.Store.BoardDependencies(ctx)
	if err != nil {
		return nil, err
	}
	pulls, err := a.cachedPulls(ctx)
	if err != nil {
		return nil, err
	}

	for _, u := range unified {
		t := data.Task{
			ID:           u.ID,
			Source:       u.Source,
			ExternalID:   u.ExternalID,
			ProjectID:    u.ProjectID,
			RepositoryID: u.RepositoryID,
			Number:       u.Number,
			Title:        u.Title,
			Description:  u.Description,
			Stage:        u.Stage,
			IssueNumber:  u.legacyIssue,
			Branch:       u.legacyBranch,
			PRNumber:     u.legacyPRNumber,
			Position:     u.Position,
			CreatedAt:    u.CreatedAt,
			UpdatedAt:    u.UpdatedAt,
		}
		repo := u.Repo
		if repo == "" {
			repo = taskRepo(t, names)
		}
		c := Card{
			Task:            t,
			Adopted:         u.Adopted,
			Repo:            repo,
			URL:             u.URL,
			ExternalState:   u.State,
			StateReason:     u.StateReason,
			Author:          u.Author,
			Assignees:       u.Assignees,
			Labels:          u.Labels,
			LabelColors:     u.LabelColors,
			Milestone:       u.Milestone,
			Comments:        u.Comments,
			Threads:         byTask[u.ID],
			ArchivedThreads: archived[u.ID],
			ParentTitle:     parents[u.ID],
			Pulls:           []CardPull{},
			HasPlan:         withPlan[u.ID],
			PlanAccepted:    planAccepted[u.ID],
			Blockers:        []string{},
		}
		if c.Threads == nil {
			c.Threads = []data.Thread{}
		}

		// Deduplicate PRs by (repo, number): thread_pulls first, then closing_prs.
		type prKey struct {
			repo   string
			number int
		}
		prIndex := map[prKey]int{}
		addPR := func(rName, repoID string, num int, threadID string, external bool) {
			k := prKey{repo: pullNumberKey(rName, int64(num)).repo, number: num}
			if rName == "" {
				k.repo = repoID
			}
			if idx, ok := prIndex[k]; ok {
				if threadID != "" {
					c.Pulls[idx].ThreadIDs = append(c.Pulls[idx].ThreadIDs, threadID)
					c.Pulls[idx].External = false
				}
				return
			}
			cp := CardPull{
				Repo:         rName,
				RepositoryID: repoID,
				Number:       num,
				State:        "unknown",
				External:     external,
			}
			if threadID != "" {
				cp.ThreadIDs = []string{threadID}
			}
			if p, ok := pulls[pullNumberKey(rName, int64(num))]; ok {
				if p.state != "" {
					cp.State = p.state
				}
				if p.raw != "" && p.raw != "{}" {
					var full github.Pull
					if err := json.Unmarshal([]byte(p.raw), &full); err == nil {
						cp.Title = full.Title
						cp.URL = full.URL
						cp.CI = full.CI
						cp.CIPending = full.CIPending
						cp.CIFailed = full.CIFailed
						cp.Mergeable = full.Mergeable
						cp.ReviewDecision = full.ReviewDecision
						cp.ReviewRequests = full.ReviewRequests
						cp.UpdatedAt = full.UpdatedAt
						if full.Draft && cp.State == "open" {
							cp.State = "draft"
						}
						if c.Pull == nil {
							c.Pull = &full
						}
					}
				}
			}
			prIndex[k] = len(c.Pulls)
			c.Pulls = append(c.Pulls, cp)
		}

		threadSummaries := make([]board.ThreadSummary, 0, len(c.Threads))
		for _, th := range append(append([]data.Thread{}, c.Threads...), c.ArchivedThreads...) {
			if th.ArchivedAt == nil {
				threadSummaries = append(threadSummaries, board.ThreadSummary{
					Status: th.Status,
					Kind:   th.Kind,
					Unread: th.Unread,
				})
			}
			for _, tp := range tpByThread[th.ID] {
				rName := names[tp.RepositoryID]
				if rName == "" {
					rName = repo
				}
				p := pulls[pullNumberKey(rName, tp.Number)]
				if !cycle.Current(th.CycleStartedAt, tp.CreatedAt, p.finished) {
					if !filter.ByThread {
						state := p.state
						if state == "" {
							state = "unknown"
						}
						c.History = append(c.History, CardPull{Repo: rName, RepositoryID: tp.RepositoryID, Number: int(tp.Number), State: state, ThreadIDs: []string{th.ID}})
					}
					continue
				}
				addPR(rName, tp.RepositoryID, int(tp.Number), th.ID, false)
			}
		}
		for _, num := range u.ClosingPRs {
			repoID := ""
			if u.RepositoryID != nil {
				repoID = *u.RepositoryID
			}
			addPR(repo, repoID, num, "", true)
		}

		// Legacy fallback if task still has pr_number/branch in task_pulls
		if len(c.Pulls) == 0 && len(c.History) == 0 && !filter.ByThread {
			if key, ok := taskPullKey(c.Repo, t); ok {
				p := pulls[key]
				if p.number > 0 {
					n := int64(p.number)
					c.PRNumber, c.PRState = &n, p.state
					repoID := ""
					if t.RepositoryID != nil {
						repoID = *t.RepositoryID
					}
					addPR(c.Repo, repoID, p.number, "", false)
					if len(c.Pulls) > 0 && p.state != "" {
						c.Pulls[len(c.Pulls)-1].State = p.state
					}
				}
			}
		}
		if len(c.Pulls) == 0 && len(c.History) > 0 {
			c.PRNumber = nil
		}
		if len(c.Pulls) == 1 {
			n := int64(c.Pulls[0].Number)
			c.PRNumber = &n
		}
		if len(c.Pulls) > 1 {
			c.Pull = nil
			c.PRNumber = nil
			c.PRState = ""
		}
		if len(c.Pulls) == 1 && c.PRState == "" && c.Pulls[0].State != "unknown" {
			c.PRState = c.Pulls[0].State
		}

		summaries := make([]board.PullSummary, 0, len(c.Pulls))
		for _, cp := range c.Pulls {
			summaries = append(summaries, board.PullSummary{
				Repo:           cp.Repo,
				Number:         cp.Number,
				State:          cp.State,
				CI:             cp.CI,
				CIPending:      cp.CIPending,
				CIFailed:       cp.CIFailed,
				Mergeable:      cp.Mergeable,
				ReviewDecision: cp.ReviewDecision,
				ReviewRequests: cp.ReviewRequests,
			})
		}

		// A restored thread has no pending work until a new PR or turn arrives.
		if len(summaries) == 0 && !filter.ByThread && len(c.History) > 0 {
			for _, th := range c.Threads {
				if th.CycleStartedAt == nil {
					continue
				}
				for _, p := range c.History {
					if p.State == "merged" && p.ThreadIDs[0] == th.ID {
						summaries = append(summaries, board.PullSummary{State: "merged"})
						break
					}
				}
			}
		}
		source := u.Source
		if filter.ByThread {
			source = "internal"
		}
		res := board.Evaluate(board.CardInput{
			Source:         source,
			Stage:          u.Stage,
			ExternalState:  u.State,
			ExternalReason: u.StateReason,
			HasPlan:        c.HasPlan,
			PlanAccepted:   c.PlanAccepted,
			Threads:        threadSummaries,
			Pulls:          summaries,
		})
		c.Column = string(res.Column)
		c.Reason = res.Reason

		cards = append(cards, c)
	}
	// A blocker is finished by its own column when it is among these cards.
	column := make(map[string]string, len(cards))
	for _, c := range cards {
		column[c.ID] = c.Column
	}
	for i := range cards {
		for _, b := range deps[cards[i].ID] {
			finished := board.Finished(localBoardCard(Card{Task: b, Repo: taskRepo(b, names)}, pulls))
			if col, ok := column[b.ID]; ok {
				finished = col == string(board.Done) || col == string(board.Cancelled)
			}
			if !finished {
				cards[i].Blockers = append(cards[i].Blockers, b.ID)
			}
		}
	}
	return cards, nil
}

func localBoardCard(c Card, pulls map[pullKey]cachedPull) board.Card {
	key, _ := taskPullKey(c.Repo, c.Task)
	p := pulls[key]
	return board.Card{Stage: c.Stage, HasPRNumber: c.PRNumber != nil || p.number > 0, PRState: p.state}
}

func (a *Tasks) Columns(ctx context.Context) (map[string]notify.Column, error) {
	cards, err := a.BoardMulti(ctx, TaskFilter{})
	if err != nil {
		return nil, err
	}
	out := make(map[string]notify.Column, len(cards))
	for _, c := range cards {
		col := notify.Column{Name: c.Column}
		if c.Pull != nil {
			col.Stamp = fmt.Sprintf("%d@%s", c.Pull.Number, c.Pull.UpdatedAt)
		}
		out[c.ID] = col
	}
	return out, nil
}
