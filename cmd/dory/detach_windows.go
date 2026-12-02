//go:build windows

package main

import (
	"os"
	"os/exec"
	"syscall"
)

// detach runs the core on its own, in a console of its own without a window
// and in its own process group, so closing the app or the terminal that
// started it does not stop it. DETACHED_PROCESS is left out on purpose:
// Windows ignores CREATE_NO_WINDOW with it, and a core without a console
// makes every console program it starts open a visible window.
func detach(cmd *exec.Cmd) {
	const createNoWindow, newProcessGroup = 0x08000000, 0x00000200
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNoWindow | newProcessGroup, HideWindow: true}
}

// terminate kills the core: Windows has no signal to ask a process to stop,
// so stop asks the core over its control channel before this.
func terminate(p *os.Process) error { return p.Kill() }
