//go:build windows

package kit

import (
	"os/exec"
	"syscall"

	"github.com/migueel15/dory/internal/cmdexec"
)

// Interruptible: Windows has no process groups to signal; the harness is killed.
func Interruptible(cmd *exec.Cmd) {}

// StopGroup: Windows has no process groups to signal, so the harness is
// killed with every process it started, such as MCP servers and shells.
func StopGroup(cmd *exec.Cmd, _ syscall.Signal) {
	if cmd.Process != nil {
		_ = cmdexec.KillTree(cmd.Process)
	}
}
