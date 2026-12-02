//go:build windows

package acp

import (
	"os/exec"
	"syscall"

	"github.com/migueel15/dory/internal/cmdexec"
)

// interruptible: Windows has no process groups to signal; the agent is killed.
func interruptible(cmd *exec.Cmd) {}

// stopGroup: Windows has no process groups to signal, so the agent is killed
// with every process it started.
func stopGroup(cmd *exec.Cmd, _ syscall.Signal) {
	if cmd.Process != nil {
		_ = cmdexec.KillTree(cmd.Process)
	}
}
