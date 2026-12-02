//go:build windows

package cmdexec

import (
	"os"
	"os/exec"
	"strconv"
	"syscall"
)

const createNoWindow = 0x08000000

// hide starts the command without a console window. Its children inherit
// that hidden console, so they do not open one either. A cancelled command
// ends with its whole tree: Process.Kill alone would leave the MCP servers,
// shells and tools it started running.
func hide(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNoWindow, HideWindow: true}
	if cmd.Cancel != nil {
		cmd.Cancel = func() error { return killTree(cmd.Process) }
	}
}

// killTree runs taskkill on the tree of p, then kills p in case taskkill
// could not. It reports success once either one ended p.
func killTree(p *os.Process) error {
	if Command("taskkill", "/PID", strconv.Itoa(p.Pid), "/T", "/F").Run() == nil {
		_ = p.Kill()
		return nil
	}
	return p.Kill()
}
