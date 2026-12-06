package runtime

import (
	"context"
	"strings"
)

// SetGeneralInstructions installs the source of the user's general instructions
// for chat threads. The callback is read on every turn, so an edit in Dory
// reaches the next turn without restarting the node. A nil callback leaves
// chat threads without user instructions.
func (m *Manager) SetGeneralInstructions(f func(context.Context) string) {
	m.generalInstructions = f
}

// userGeneral returns the user's general instructions, trimmed, or "" when
// none are configured.
func (m *Manager) userGeneral(ctx context.Context) string {
	if m == nil || m.generalInstructions == nil {
		return ""
	}
	return strings.TrimSpace(m.generalInstructions(ctx))
}
