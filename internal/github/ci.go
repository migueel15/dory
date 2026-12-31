package github

import (
	"context"
	"fmt"
	"log"
)

// The rollup lists the current checks within each suite, including suites
// from earlier runs on the same SHA. Suites can also precede their first job.
const suiteFields = `pageInfo { hasNextPage endCursor } nodes {
  id status conclusion app { slug } workflowRun { workflow { id } event runNumber runAttempt }
}`
const contextFields = `pageInfo { hasNextPage endCursor } nodes {
  ... on CheckRun { id status conclusion checkSuite { id } }
}`

type suite struct {
	ID, Status, Conclusion string
	App                    struct{ Slug string }
	WorkflowRun            *struct {
		Workflow              struct{ ID string }
		Event                 string
		RunNumber, RunAttempt int
	}
}

type check struct {
	ID, Status, Conclusion string
	CheckSuite             struct{ ID string }
}

type ciPage[T any] struct {
	PageInfo pageInfo
	Nodes    []T
}

type wireCI struct {
	ID          string
	CheckSuites ciPage[suite]
	Rollup      struct {
		State    string
		Contexts struct {
			ciPage[check]
			Statuses []stateCount `json:"statusContextCountsByState"`
		}
	} `json:"statusCheckRollup"`
}

// Only large commits need extra reads. Pin every page to the same commit.
func (w *wireCI) remaining(ctx context.Context, c *Client) error {
	for w.CheckSuites.PageInfo.HasNext || w.Rollup.Contexts.PageInfo.HasNext {
		suites, checks := &w.CheckSuites, &w.Rollup.Contexts
		var next struct{ Node wireCI }
		const query = `query($id:ID!, $s:String, $c:String, $moreSuites:Boolean!, $moreChecks:Boolean!) {
		  node(id:$id) { ... on Commit {
		    checkSuites(first:100, after:$s) @include(if:$moreSuites) { ` + suiteFields + ` }
		    statusCheckRollup @include(if:$moreChecks) { contexts(first:100, after:$c) { ` + contextFields + ` } }
		  } }
		}`
		if err := c.graphql(ctx, query, map[string]any{
			"id": w.ID, "s": suites.PageInfo.End, "c": checks.PageInfo.End,
			"moreSuites": suites.PageInfo.HasNext, "moreChecks": checks.PageInfo.HasNext,
		}, &next); err != nil {
			return err
		}
		if suites.PageInfo.HasNext && len(next.Node.CheckSuites.Nodes) == 0 ||
			checks.PageInfo.HasNext && len(next.Node.Rollup.Contexts.Nodes) == 0 {
			return fmt.Errorf("incomplete GitHub CI page")
		}
		suites.Nodes = append(suites.Nodes, next.Node.CheckSuites.Nodes...)
		suites.PageInfo = next.Node.CheckSuites.PageInfo
		checks.Nodes = append(checks.Nodes, next.Node.Rollup.Contexts.Nodes...)
		checks.PageInfo = next.Node.Rollup.Contexts.PageInfo
	}
	return nil
}

func (w *wireCI) apply(ctx context.Context, c *Client, p *Pull) {
	p.ciRef = w.ID
	if err := w.remaining(ctx, c); err != nil {
		log.Printf("github: CI %s#%d: %v", p.Repo, p.Number, err)
		p.CI = "PENDING" // No fraction or success from an incomplete snapshot.
		return
	}
	w.summarize(p)
}

// Each workflow/event has its own run sequence. Neither the order of the
// rollup nor job names identify a run (matrix jobs may share a name).
func superseded(suites []suite) map[string]bool {
	latest := map[string]suite{}
	obsolete := map[string]bool{}
	for _, s := range suites {
		r := s.WorkflowRun
		if r == nil || r.Workflow.ID == "" {
			continue
		}
		key := r.Workflow.ID + "/" + r.Event
		old := latest[key]
		prev := old.WorkflowRun
		if prev == nil || r.RunNumber > prev.RunNumber || r.RunNumber == prev.RunNumber && r.RunAttempt > prev.RunAttempt {
			latest[key] = s
			if prev != nil && old.ID != s.ID {
				obsolete[old.ID] = true
			}
		} else if old.ID != s.ID {
			obsolete[s.ID] = true
		}
	}
	return obsolete
}

func (w *wireCI) summarize(p *Pull) {
	obsolete := superseded(w.CheckSuites.Nodes)
	running, failed, cancelled, effective := false, false, false, false
	outcome := func(state string) {
		switch state {
		case "SKIPPED", "NEUTRAL":
		case "SUCCESS":
			effective = true
		case "CANCELLED":
			cancelled = true
		default:
			failed = true
		}
	}
	var runs []stateCount
	seen, active := map[string]bool{}, map[string]bool{}
	for _, ch := range w.Rollup.Contexts.Nodes {
		// Commit statuses are counted separately. Pages of a changing
		// rollup can overlap, so count each check id only once.
		if ch.Status == "" || obsolete[ch.CheckSuite.ID] || seen[ch.ID] {
			continue
		}
		if ch.ID != "" {
			seen[ch.ID] = true
		}
		active[ch.CheckSuite.ID] = true
		state := "PENDING"
		if ch.Status == "COMPLETED" && ch.Conclusion != "" {
			state = ch.Conclusion
			outcome(state)
		}
		runs = append(runs, stateCount{state, 1})
	}
	for _, s := range w.CheckSuites.Nodes {
		// Unrelated apps often leave empty suites queued indefinitely.
		if obsolete[s.ID] || s.WorkflowRun == nil && s.App.Slug != "github-actions" && !active[s.ID] {
			continue
		}
		p.ciRef += ":" + s.ID
		if r := s.WorkflowRun; r != nil {
			p.ciRef += fmt.Sprintf(".%d", r.RunAttempt)
		}
		// Suites gate completion but never add to the visible denominator.
		if s.Status != "COMPLETED" || s.Conclusion == "" {
			running = true
		} else {
			outcome(s.Conclusion)
		}
	}
	statuses := w.Rollup.Contexts.Statuses
	for _, st := range statuses {
		if st.Count > 0 && st.State == "SUCCESS" {
			effective = true
		}
		if st.Count > 0 && (st.State == "ERROR" || st.State == "FAILURE") {
			failed = true
		}
	}
	p.CIPassed, p.CIFailed, p.CIPending = countChecks(runs, statuses)
	switch {
	case running || p.CIPending > 0 || w.Rollup.State == "EXPECTED" || w.Rollup.State == "PENDING" && len(obsolete) == 0:
		p.CI = "PENDING"
	case failed || !cancelled && len(obsolete) == 0 && (w.Rollup.State == "FAILURE" || w.Rollup.State == "ERROR"):
		p.CI = "FAILURE"
	case cancelled:
		p.CI = "CANCELLED"
	case effective:
		p.CI = "SUCCESS"
	case p.CIPassed > 0:
		p.CI = "SKIPPED"
	default:
		p.CI = w.Rollup.State
	}
}
