package board

import "testing"

func TestEvaluate(t *testing.T) {
	cases := []struct {
		name       string
		in         CardInput
		wantCol    Column
		wantReason string
	}{
		{
			name:    "plan accepted with idle plan thread stays ready",
			in:      CardInput{Source: "internal", Stage: "inbox", HasPlan: true, PlanAccepted: true, Threads: []ThreadSummary{{Status: "idle", Kind: "plan"}}},
			wantCol: Ready,
		},
		{
			name:       "plan accepted with idle implement thread without PR does not regress to ready",
			in:         CardInput{Source: "internal", Stage: "ready", HasPlan: true, PlanAccepted: true, Threads: []ThreadSummary{{Status: "idle", Kind: "implement"}}},
			wantCol:    NeedsYou,
			wantReason: "implemented_no_pr",
		},
		{
			name:       "working plan thread moves to working with planning reason",
			in:         CardInput{Source: "internal", Stage: "inbox", Threads: []ThreadSummary{{Status: "working", Kind: "plan"}}},
			wantCol:    Working,
			wantReason: "planning",
		},
		{
			name:    "working implement thread moves to working",
			in:      CardInput{Source: "internal", PlanAccepted: true, Threads: []ThreadSummary{{Status: "working", Kind: "implement"}}},
			wantCol: Working,
		},
		{
			name: "CI failure needs attention while a thread works",
			in: CardInput{
				Source:  "internal",
				Threads: []ThreadSummary{{Status: "working", Kind: "implement"}},
				Pulls:   []PullSummary{{Number: 1, State: "open", CI: "FAILURE"}},
			},
			wantCol: NeedsYou, wantReason: "ci_failed",
		},
		{
			name: "waiting thread takes priority over working sibling", in: CardInput{Source: "internal", Threads: []ThreadSummary{{Status: "working"}, {Status: "waiting"}}}, wantCol: NeedsYou, wantReason: "waiting_thread",
		}, {
			name:       "waiting thread moves to needs_you",
			in:         CardInput{Source: "internal", Threads: []ThreadSummary{{Status: "waiting", Kind: "implement"}}},
			wantCol:    NeedsYou,
			wantReason: "waiting_thread",
		},
		{
			name:       "error thread moves to needs_you",
			in:         CardInput{Source: "internal", Threads: []ThreadSummary{{Status: "error", Kind: "implement"}}},
			wantCol:    NeedsYou,
			wantReason: "error_thread",
		},
		{
			name:       "idle plan thread with unaccepted plan needs approval",
			in:         CardInput{Source: "internal", Stage: "inbox", HasPlan: true, PlanAccepted: false, Threads: []ThreadSummary{{Status: "idle", Kind: "plan"}}},
			wantCol:    NeedsYou,
			wantReason: "plan_pending",
		},
		{
			name:       "idle plan thread without plan needs you",
			in:         CardInput{Source: "internal", Stage: "inbox", Threads: []ThreadSummary{{Status: "idle", Kind: "plan"}}},
			wantCol:    NeedsYou,
			wantReason: "idle_thread",
		},
		{
			name: "draft PR with explicit validating stage needs user validation",
			in: CardInput{
				Source:  "internal",
				Stage:   "validating",
				Threads: []ThreadSummary{{Status: "idle", Kind: "implement", Unread: false}},
				Pulls:   []PullSummary{{Number: 7, State: "draft"}},
			},
			wantCol:    NeedsYou,
			wantReason: "ready_to_validate",
		},
		{
			name: "draft PR without validating and unread thread needs user attention",
			in: CardInput{
				Source:  "internal",
				Stage:   "ready",
				Threads: []ThreadSummary{{Status: "idle", Kind: "implement", Unread: true}},
				Pulls:   []PullSummary{{Number: 7, State: "draft"}},
			},
			wantCol:    NeedsYou,
			wantReason: "idle_thread",
		},
		{
			name: "draft PR without validating and read thread stays working as draft WIP",
			in: CardInput{
				Source:  "internal",
				Stage:   "ready",
				Threads: []ThreadSummary{{Status: "idle", Kind: "implement", Unread: false}},
				Pulls:   []PullSummary{{Number: 7, State: "draft"}},
			},
			wantCol:    Working,
			wantReason: "draft_pr",
		},
		{
			name: "external draft PR without threads stays working as draft WIP",
			in: CardInput{
				Source:        "github",
				ExternalState: "open",
				Pulls:         []PullSummary{{Number: 7, State: "draft"}},
			},
			wantCol:    Working,
			wantReason: "draft_pr",
		},
		{
			name: "validating without PR stays in needs_you ready_to_validate",
			in: CardInput{
				Source:  "internal",
				Stage:   "validating",
				Threads: []ThreadSummary{{Status: "idle", Kind: "implement"}},
			},
			wantCol:    NeedsYou,
			wantReason: "ready_to_validate",
		},
		{
			name: "open PR with pending CI stays in review even with no reviewers",
			in: CardInput{
				Source: "internal",
				Pulls:  []PullSummary{{Number: 1, State: "open", CI: "PENDING", CIPending: 2}},
			},
			wantCol: InReview,
		},
		{
			name: "open PR with merge conflicts needs you",
			in: CardInput{
				Source: "internal",
				Pulls:  []PullSummary{{Number: 1, State: "open", Mergeable: "CONFLICTING", ReviewDecision: "APPROVED"}},
			},
			wantCol:    NeedsYou,
			wantReason: "merge_conflicts",
		},
		{
			name: "1 of 2 PRs merged keeps task active in review",
			in: CardInput{
				Source: "internal",
				Pulls: []PullSummary{
					{Number: 1, State: "merged"},
					{Number: 2, State: "open", ReviewRequests: []string{"alice"}},
				},
			},
			wantCol: InReview,
		},
		{
			name: "2 of 2 PRs merged marks internal task done",
			in: CardInput{
				Source: "internal",
				Pulls: []PullSummary{
					{Number: 1, State: "merged"},
					{Number: 2, State: "merged"},
				},
			},
			wantCol: Done,
		},
		{
			name: "new draft PR on done internal task reopens to working",
			in: CardInput{
				Source: "internal",
				Stage:  "done",
				Pulls: []PullSummary{
					{Number: 1, State: "merged"},
					{Number: 2, State: "draft"},
				},
			},
			wantCol:    Working,
			wantReason: "draft_pr",
		},
		{
			name: "open external issue with all PRs merged needs you",
			in: CardInput{
				Source:        "github",
				ExternalState: "open",
				Pulls: []PullSummary{
					{Number: 10, State: "merged"},
				},
			},
			wantCol:    NeedsYou,
			wantReason: "issue_open_pulls_merged",
		},
		{
			name: "closed external issue NOT_PLANNED is cancelled",
			in: CardInput{
				Source:         "github",
				ExternalState:  "closed",
				ExternalReason: "NOT_PLANNED",
			},
			wantCol:    Cancelled,
			wantReason: "external_not_planned",
		},
		{
			name: "closed external issue COMPLETED is done",
			in: CardInput{
				Source:         "github",
				ExternalState:  "closed",
				ExternalReason: "COMPLETED",
			},
			wantCol:    Done,
			wantReason: "external_closed",
		},
		{
			name: "internal validating task with merged PR is done",
			in: CardInput{
				Source: "internal",
				Stage:  "validating",
				Pulls: []PullSummary{
					{Number: 704, State: "merged"},
				},
			},
			wantCol: Done,
		},
		{
			name: "open external issue in validating with all PRs merged needs you",
			in: CardInput{
				Source:        "github",
				Stage:         "validating",
				ExternalState: "open",
				Pulls: []PullSummary{
					{Number: 10, State: "merged"},
				},
			},
			wantCol:    NeedsYou,
			wantReason: "issue_open_pulls_merged",
		},
		{
			name: "all PRs closed without merge is cancelled",
			in: CardInput{
				Source: "internal",
				Stage:  "ready",
				Pulls: []PullSummary{
					{Number: 1, State: "closed"},
				},
			},
			wantCol:    Cancelled,
			wantReason: "pr_closed_unmerged",
		},
		{
			name: "validating task with all PRs closed without merge is cancelled",
			in: CardInput{
				Source: "internal",
				Stage:  "validating",
				Pulls: []PullSummary{
					{Number: 668, State: "closed"},
				},
			},
			wantCol:    Cancelled,
			wantReason: "pr_closed_unmerged",
		},
		{
			name: "CI failure on open PR needs you",
			in: CardInput{
				Source: "internal",
				Pulls: []PullSummary{
					{Number: 1, State: "open", CI: "FAILURE"},
				},
			},
			wantCol:    NeedsYou,
			wantReason: "ci_failed",
		},
		{
			name: "approved open PR with green CI is ready to merge",
			in: CardInput{
				Source: "internal",
				Pulls: []PullSummary{
					{Number: 1, State: "open", CI: "SUCCESS", ReviewDecision: "APPROVED"},
				},
			},
			wantCol: ReadyToMerge,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := Evaluate(tc.in)
			if got.Column != tc.wantCol {
				t.Errorf("Column = %q, want %q (reason=%q)", got.Column, tc.wantCol, got.Reason)
			}
			if tc.wantReason != "" && got.Reason != tc.wantReason {
				t.Errorf("Reason = %q, want %q", got.Reason, tc.wantReason)
			}
		})
	}
}
