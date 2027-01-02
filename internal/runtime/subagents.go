package runtime

import (
	"context"
	"regexp"
	"strings"

	"github.com/migueel15/dory/internal/data"
)

// resultChars caps the result a subagent hands to its parent.
const resultChars = 4000

// harnessMarkers are inline markers a harness leaves in its answers, such as
// codex web citations between U+E200 and U+E201; they are not text.
var harnessMarkers = regexp.MustCompile("\uE200[^\uE201]*\uE201")

// CanSpawn says whether parent may launch one more subagent: a subagent
// cannot launch its own. A thread may have any number working at once.
func (m *Manager) CanSpawn(_ context.Context, parent data.Thread) error {
	if parent.ParentID != nil {
		return data.ErrInvalid.Msgf("a subagent cannot launch subagents")
	}
	return nil
}

// notifyParent hands the outcome of a finished subagent or crew turn to the
// node of its parent (or captain), which records it and wakes it.
func (m *Manager) notifyParent(ctx context.Context, child data.Thread, status string, stopped bool) {
	parentID := ""
	if child.ParentID != nil && *child.ParentID != "" {
		parentID = *child.ParentID
	} else if child.CaptainID != nil && *child.CaptainID != "" {
		parentID = *child.CaptainID
	}
	if parentID == "" {
		return
	}
	parent, err := m.store.Threads().Get(ctx, parentID)
	if err != nil || parent.ArchivedAt != nil {
		return
	}
	outcome := map[string]string{"idle": "completed", "error": "failed", "waiting": "waiting"}[status]
	if stopped {
		outcome = "interrupted"
	}
	if outcome == "" {
		return
	}
	var result string
	if msgs, err := m.Messages(ctx, child.ID); err == nil {
		for _, msg := range msgs {
			if msg.Role == "assistant" {
				result = msg.Text
			}
		}
	}
	result = strings.TrimSpace(harnessMarkers.ReplaceAllString(result, ""))
	if r := []rune(result); len(r) > resultChars {
		result = string(r[:resultChars]) + "…"
	}
	if fresh, err := m.store.Threads().Get(ctx, child.ID); err == nil {
		child = fresh
	}
	m.deliver(ctx, parent.NodeID, Outcome{ParentThreadID: parent.ID, ChildThreadID: child.ID, ChildNodeID: m.node, Title: child.Title, Status: outcome, Result: result})
}

// notifyParentFailure delivers a pre-start failure (such as git sync, worktree
// creation or provider startup failure) to the parent node even when no
// assistant message exists, so the delegation never stays stuck in "running".
func (m *Manager) notifyParentFailure(ctx context.Context, child data.Thread, detail string) {
	parentID := ""
	if child.ParentID != nil && *child.ParentID != "" {
		parentID = *child.ParentID
	} else if child.CaptainID != nil && *child.CaptainID != "" {
		parentID = *child.CaptainID
	}
	if parentID == "" {
		return
	}
	parent, err := m.store.Threads().Get(ctx, parentID)
	if err != nil || parent.ArchivedAt != nil {
		return
	}
	result := strings.TrimSpace(harnessMarkers.ReplaceAllString(detail, ""))
	if r := []rune(result); len(r) > resultChars {
		result = string(r[:resultChars]) + "…"
	}
	if fresh, err := m.store.Threads().Get(ctx, child.ID); err == nil {
		child = fresh
	}
	m.deliver(ctx, parent.NodeID, Outcome{
		ParentThreadID: parent.ID,
		ChildThreadID:  child.ID,
		ChildNodeID:    m.node,
		Title:          child.Title,
		Status:         "failed",
		Result:         result,
	})
}
