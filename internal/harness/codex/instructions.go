package codex

import (
	"path/filepath"

	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/kit"
)

// InstructionsFile is the user's global instructions file for Codex.
func (c Codex) InstructionsFile(p harness.Paths) string {
	return filepath.Join(kit.AccountDir(p, c), "AGENTS.md")
}
