package claude

import (
	"path/filepath"

	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/kit"
)

// InstructionsFile is the user's global instructions File for Claude Code.
func (c Claude) InstructionsFile(p harness.Paths) string {
	return filepath.Join(kit.AccountDir(p, c), "CLAUDE.md")
}
