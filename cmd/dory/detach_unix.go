//go:build !windows

package main

import (
	"os"
	"os/exec"
	"syscall"
)

// detach lets a started process outlive this one.
func detach(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Setsid = true
}

// detachGUI lets a GUI process outlive this one.
func detachGUI(cmd *exec.Cmd) { detach(cmd) }

func terminate(p *os.Process) error { return p.Signal(syscall.SIGTERM) }
