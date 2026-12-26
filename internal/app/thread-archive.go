package app

import (
	"context"
	"slices"

	"github.com/migueel15/dory/internal/data"
)

// ArchiveScope chooses what a group archival covers.
type ArchiveScope string

const (
	// ArchiveScopeThread archives the thread and then its subagents.
	ArchiveScopeThread ArchiveScope = "thread"
	// ArchiveScopeSubagents archives only the subagents of the thread.
	ArchiveScopeSubagents ArchiveScope = "subagents"
)

// ArchiveGroupRequest asks to archive a thread with its subagents. Resolving
// the children and their state happens on the server.
type ArchiveGroupRequest struct {
	ThreadID string
	Scope    ArchiveScope
	// KeepWorktree applies to the parent; subagents always keep theirs, since
	// their branches are reviewed after the fact.
	KeepWorktree bool
	// AllowInterrupt archives even when turns are running, stopping them.
	AllowInterrupt bool
	// ExpectedActiveIDs is the set of active turns the caller was warned
	// about. A new active turn appears as NeedsConfirmation instead of being
	// stopped behind the caller's back.
	ExpectedActiveIDs []string
	// ExcludeActiveID is a thread whose own turn does not count as active, such
	// as the calling thread when the archival is deferred over MCP.
	ExcludeActiveID string
}

// ArchiveFailure is a thread that could not be archived.
type ArchiveFailure struct {
	ThreadID string `json:"thread_id"`
	Title    string `json:"title"`
	Error    string `json:"error"`

	// node and err let a batch notice that a whole node is unreachable.
	node string
	err  error
}

// ArchiveGroupResult says what the archival did, or what the caller must
// confirm before it does anything.
type ArchiveGroupResult struct {
	Scope             ArchiveScope     `json:"scope"`
	ThreadID          string           `json:"thread_id"`
	NeedsConfirmation bool             `json:"needs_confirmation"`
	ActiveIDs         []string         `json:"active_ids,omitempty"`
	ActiveCount       int              `json:"active_count"`
	IncludesParent    bool             `json:"includes_parent"`
	Archived          []string         `json:"archived"`
	Skipped           []string         `json:"skipped"`
	Pending           []string         `json:"pending"`
	Failed            []ArchiveFailure `json:"failed"`
}

// ArchiveGroup archives a thread with its subagents in one action. It never
// stops a running turn that the caller did not confirm, and it archives the
// parent last, only when every subagent went through, so a partial failure is
// retried where it stopped.
func (s *Threads) ArchiveGroup(ctx context.Context, req ArchiveGroupRequest) (ArchiveGroupResult, error) {
	scope := req.Scope
	if scope == "" {
		scope = ArchiveScopeSubagents
	}
	if scope != ArchiveScopeThread && scope != ArchiveScopeSubagents {
		return ArchiveGroupResult{}, data.ErrInvalid.Msgf("unknown archive scope %q", scope)
	}
	res := ArchiveGroupResult{
		Scope:          scope,
		ThreadID:       req.ThreadID,
		IncludesParent: scope == ArchiveScopeThread,
		Archived:       []string{},
		Skipped:        []string{},
		Pending:        []string{},
		Failed:         []ArchiveFailure{},
	}
	parent, err := s.Store.ThreadIncludingArchived(ctx, req.ThreadID)
	if err != nil {
		return res, err
	}
	children, err := s.Store.ChildThreads(ctx, req.ThreadID, true)
	if err != nil {
		return res, err
	}
	targets := make([]data.Thread, 0, len(children))
	for _, child := range children {
		if child.ArchivedAt != nil {
			res.Skipped = append(res.Skipped, child.ID)
			continue
		}
		targets = append(targets, child)
	}
	includeParent := scope == ArchiveScopeThread && parent.ArchivedAt == nil
	if scope == ArchiveScopeThread && parent.ArchivedAt != nil {
		res.Skipped = append(res.Skipped, parent.ID)
	}
	active := s.activeIDs(targets, req.ExcludeActiveID)
	if includeParent && parent.ID != req.ExcludeActiveID && s.threadActive(parent) {
		active = append(active, parent.ID)
	}
	res.ActiveIDs, res.ActiveCount = active, len(active)
	if len(active) > 0 && !req.AllowInterrupt {
		res.NeedsConfirmation = true
		return res, nil
	}
	if req.AllowInterrupt && len(req.ExpectedActiveIDs) > 0 {
		var fresh []string
		for _, id := range active {
			if !slices.Contains(req.ExpectedActiveIDs, id) {
				fresh = append(fresh, id)
			}
		}
		if len(fresh) > 0 {
			res.NeedsConfirmation, res.ActiveIDs, res.ActiveCount = true, fresh, len(fresh)
			return res, nil
		}
	}
	for _, child := range targets {
		if child.ID == req.ExcludeActiveID {
			res.Skipped = append(res.Skipped, child.ID)
			continue
		}
		if err := s.archiveSubagent(ctx, parent.ID, child.ID, req.KeepWorktree); err != nil {
			res.Failed = append(res.Failed, ArchiveFailure{ThreadID: child.ID, Title: child.Title, Error: err.Error(), node: child.NodeID, err: err})
			continue
		}
		res.Archived = append(res.Archived, child.ID)
	}
	if !includeParent {
		return res, nil
	}
	if len(res.Failed) > 0 {
		res.Pending = append(res.Pending, parent.ID)
		return res, nil
	}
	if err := s.Archive(ctx, parent.ID, ArchiveOptions{KeepWorktree: req.KeepWorktree, StrictInterrupt: true}); err != nil {
		res.Failed = append(res.Failed, ArchiveFailure{ThreadID: parent.ID, Title: parent.Title, Error: err.Error(), node: parent.NodeID, err: err})
		return res, nil
	}
	res.Archived = append(res.Archived, parent.ID)
	return res, nil
}

// archiveSubagent closes the open delegations of the pair and then archives
// the child, removing its own worktree when keepWorktree is false.
func (s *Threads) archiveSubagent(ctx context.Context, parentID, childID string, keepWorktree bool) error {
	if err := s.Runtime.CancelOpenDelegations(ctx, parentID, childID); err != nil {
		return err
	}
	return s.Archive(ctx, childID, ArchiveOptions{KeepWorktree: keepWorktree, StrictInterrupt: true})
}

// activeIDs lists the threads with a turn in progress on this node.
func (s *Threads) activeIDs(threads []data.Thread, exclude string) []string {
	out := []string{}
	for _, t := range threads {
		if t.ID != exclude && s.threadActive(t) {
			out = append(out, t.ID)
		}
	}
	return out
}

// threadActive reports whether a turn of the thread is running. A remote node
// only tells it through the replicated status.
func (s *Threads) threadActive(t data.Thread) bool {
	if t.Status == "working" {
		return true
	}
	return t.NodeID == s.Node && s.Runtime.Running(t.ID)
}
