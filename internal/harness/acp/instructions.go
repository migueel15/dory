package acp

import "github.com/migueel15/dory/internal/harness"

// InstructionsFile is the managed instructions file of the profile, or "".
func (d *driver) InstructionsFile(p harness.Paths) string {
	if d.p.InstructionsFile == nil {
		return ""
	}
	return d.p.InstructionsFile(p)
}

func (r rich) InstructionsFile(p harness.Paths) string { return r.driver.InstructionsFile(p) }
