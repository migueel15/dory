package antigravity

import (
	"path/filepath"

	"github.com/migueel15/dory/internal/harness"
)

// instructionsFile is the user's global instructions file for Antigravity.
func instructionsFile(p harness.Paths) string {
	return filepath.Join(p.Home, ".gemini", "GEMINI.md")
}
