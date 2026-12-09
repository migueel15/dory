//go:build windows

package main

import (
	"os"
	"os/exec"
	"syscall"
)

const (
	createNoWindow  = 0x08000000
	newProcessGroup = 0x00000200
)

// detach runs the core on its own, in a console of its own without a window
// and in its own process group, so closing the app or the terminal that
// started it does not stop it. DETACHED_PROCESS is left out on purpose:
// Windows ignores CREATE_NO_WINDOW with it, and a core without a console
// makes every console program it starts open a visible window.
func detach(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CreationFlags |= createNoWindow | newProcessGroup
	cmd.SysProcAttr.HideWindow = true
}

// detachGUI lets a GUI process (desktop app or browser window) outlive this
// one in its own process group without hiding its window.
func detachGUI(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CreationFlags |= newProcessGroup
}

// terminate kills the core: Windows has no signal to ask a process to stop,
// so stop asks the core over its control channel before this.
func terminate(p *os.Process) error { return p.Kill() }
