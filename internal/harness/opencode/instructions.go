package opencode

import (
	"path/filepath"

	"github.com/migueel15/dory/internal/harness"
)

// InstructionsFile is the user's global instructions file for OpenCode. Its
// configuration lives in ~/.config/opencode, not in the per-driver folder.
func (OpenCode) InstructionsFile(p harness.Paths) string {
	return filepath.Join(p.Home, ".config", "opencode", "AGENTS.md")
}
