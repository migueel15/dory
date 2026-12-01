// Package board derives kanban columns from task, thread and pull request state.
package board

type Column string

const (
	Inbox        Column = "inbox"
	Ready        Column = "ready"
	Working      Column = "working"
	NeedsYou     Column = "needs_you"
	InReview     Column = "in_review"
	ReadyToMerge Column = "ready_to_merge"
	Done         Column = "done"
	Cancelled    Column = "cancelled"
)

func Columns() []Column {
	return []Column{Inbox, Ready, Working, NeedsYou, InReview, ReadyToMerge, Done, Cancelled}
}

type ThreadSummary struct {
	Status string // idle | working | waiting | error
	Kind   string // implement | plan (empty treated as implement)
	Unread bool
}

type PullSummary struct {
	Repo           string
	Number         int
	State          string // draft | open | merged | closed
	CI             string
	CIPending      int
	CIFailed       int
	Mergeable      string // MERGEABLE | CONFLICTING | UNKNOWN | ""
	ReviewDecision string
	ReviewRequests []string
}

type CardInput struct {
	Source         string // internal | github
	Stage          string // manual/agent decision: "" | inbox | ready | validating | done | cancelled
	ExternalState  string // open | closed (external only)
	ExternalReason string // COMPLETED | NOT_PLANNED | ""
	HasPlan        bool
	PlanAccepted   bool
	Threads        []ThreadSummary
	Pulls          []PullSummary
}

type Result struct {
	Column Column
	Reason string
}

// Evaluate computes the deterministic kanban column and reason for a task.
func Evaluate(in CardInput) Result {
	isExternal := in.Source != "" && in.Source != "internal"

	// 1. Closed external issue
	if isExternal && in.ExternalState == "closed" {
		if in.ExternalReason == "NOT_PLANNED" {
			return Result{Column: Cancelled, Reason: "external_not_planned"}
		}
		return Result{Column: Done, Reason: "external_closed"}
	}

	// 2. Internal manually cancelled
	if !isExternal && in.Stage == "cancelled" {
		return Result{Column: Cancelled}
	}

	// Inspect threads once.
	var (
		workingImpl     bool
		workingPlan     bool
		waiting         bool
		errored         bool
		hasImplThread   bool
		hasPlanThread   bool
		hasUnreadThread bool
	)
	for _, th := range in.Threads {
		isPlan := th.Kind == "plan"
		if isPlan {
			hasPlanThread = true
		} else {
			hasImplThread = true
		}
		if th.Unread {
			hasUnreadThread = true
		}
		switch th.Status {
		case "working":
			if isPlan {
				workingPlan = true
			} else {
				workingImpl = true
			}
		case "waiting":
			waiting = true
		case "error":
			errored = true
		}
	}

	// 3. Any working thread always lives in Working (live columns).
	if workingImpl || workingPlan {
		if workingPlan && !workingImpl {
			return Result{Column: Working, Reason: "planning"}
		}
		return Result{Column: Working}
	}

	// 4. Any thread waiting on user input or in error.
	if waiting {
		return Result{Column: NeedsYou, Reason: "waiting_thread"}
	}
	if errored {
		return Result{Column: NeedsYou, Reason: "error_thread"}
	}

	// 5. Inspect pull requests for hard blockers first, then state summaries.
	hasDraft := false
	openPulls := 0
	allOpenReady := true
	hasMerged := false
	hasClosed := false
	for _, p := range in.Pulls {
		switch p.State {
		case "open", "draft":
			if p.CI == "FAILURE" || p.CI == "ERROR" || p.CIFailed > 0 {
				return Result{Column: NeedsYou, Reason: "ci_failed"}
			}
			if p.Mergeable == "CONFLICTING" {
				return Result{Column: NeedsYou, Reason: "merge_conflicts"}
			}
			if p.ReviewDecision == "CHANGES_REQUESTED" {
				return Result{Column: NeedsYou, Reason: "changes_requested"}
			}
			if p.State == "draft" {
				hasDraft = true
			} else {
				openPulls++
				ciRunning := p.CI == "PENDING" || p.CI == "EXPECTED" || p.CIPending > 0
				reviewOk := p.ReviewDecision == "APPROVED" || (p.ReviewDecision == "" && len(p.ReviewRequests) == 0)
				if ciRunning || !reviewOk {
					allOpenReady = false
				}
			}
		case "merged":
			hasMerged = true
		case "closed":
			hasClosed = true
		}
	}

	// 6. Draft PR without an active working thread:
	// - Explicit agent handoff (stage=validating) -> NeedsYou (ready_to_validate)
	// - Unread thread (safety net when agent stopped without marking validating) -> NeedsYou (idle_thread)
	// - Read or external draft PR -> Working (draft WIP)
	if hasDraft {
		if in.Stage == "validating" {
			return Result{Column: NeedsYou, Reason: "ready_to_validate"}
		}
		if hasUnreadThread {
			return Result{Column: NeedsYou, Reason: "idle_thread"}
		}
		return Result{Column: Working, Reason: "draft_pr"}
	}

	// 7. Open (ready-for-review) PRs without errors/conflicts/changes requested.
	if openPulls > 0 {
		if allOpenReady {
			return Result{Column: ReadyToMerge}
		}
		return Result{Column: InReview}
	}

	// 8. Internal manually marked done (no open or draft PRs).
	if !isExternal && in.Stage == "done" {
		return Result{Column: Done}
	}

	// 9. Explicit handoff without open/draft PR (e.g. local work or task without PR).
	if in.Stage == "validating" {
		return Result{Column: NeedsYou, Reason: "ready_to_validate"}
	}

	// 10. Pulls exist, none open/draft, at least one merged.
	if len(in.Pulls) > 0 && hasMerged {
		if !isExternal {
			return Result{Column: Done}
		}
		return Result{Column: NeedsYou, Reason: "issue_open_pulls_merged"}
	}

	// 11. All PRs closed without merge (unless user explicitly moved back to ready/inbox).
	if len(in.Pulls) > 0 && hasClosed {
		if in.Stage == "ready" {
			return Result{Column: Ready}
		}
		if in.Stage == "inbox" {
			return Result{Column: Inbox}
		}
		return Result{Column: NeedsYou, Reason: "pr_closed_unmerged"}
	}

	// 12. Idle implementation thread without PR never jumps back to Ready.
	if hasImplThread {
		return Result{Column: NeedsYou, Reason: "implemented_no_pr"}
	}

	// 13. Plan written by a planning thread awaiting user acceptance.
	if in.HasPlan && !in.PlanAccepted && hasPlanThread {
		return Result{Column: NeedsYou, Reason: "plan_pending"}
	}

	// 14. Ready: only tasks with no implementation threads and no active PRs.
	if in.Stage == "ready" || in.PlanAccepted {
		return Result{Column: Ready}
	}

	// 15. Other idle thread (e.g. planning thread finished without writing a plan yet).
	if len(in.Threads) > 0 {
		return Result{Column: NeedsYou, Reason: "idle_thread"}
	}

	// 16. Default: Inbox.
	return Result{Column: Inbox}
}

// FinishedInput reports whether a task evaluated by CardInput is Done or Cancelled.
func FinishedInput(in CardInput) bool {
	col := Evaluate(in).Column
	return col == Done || col == Cancelled
}

type PullInfo struct {
	CI             string
	ReviewDecision string
	ReviewRequests []string
}

type Card struct {
	Stage       string
	PRState     string
	HasPRNumber bool
	Pull        *PullInfo
	Threads     []string
}

func DoneByHand(c Card) bool {
	return c.Stage == "done" && !c.HasPRNumber
}

// Finished reports whether the task can stop blocking its dependents.
func Finished(c Card) bool {
	return c.Stage == "cancelled" || c.PRState == "merged" || DoneByHand(c)
}

func (c Card) Column() Column {
	if c.Stage == "cancelled" || c.PRState == "closed" {
		return Cancelled
	}
	if c.PRState == "merged" || DoneByHand(c) {
		return Done
	}
	working := false
	for _, status := range c.Threads {
		switch status {
		case "waiting", "error":
			return NeedsYou
		case "working":
			working = true
		}
	}
	if p := c.Pull; p != nil && (p.CI == "FAILURE" || p.CI == "ERROR" || p.ReviewDecision == "CHANGES_REQUESTED") {
		return NeedsYou
	}
	if working || c.PRState == "draft" {
		return Working
	}
	if p := c.Pull; p != nil {
		if p.ReviewDecision == "APPROVED" || p.ReviewDecision == "" && len(p.ReviewRequests) == 0 {
			return ReadyToMerge
		}
		return InReview
	}
	if len(c.Threads) > 0 {
		return Working
	}
	if c.Stage == "ready" {
		return Ready
	}
	return Inbox
}
