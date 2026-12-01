//go:build !windows

package cmdexec

import (
	"os"
	"os/exec"
)

// hide: only Windows opens console windows for child processes.
func hide(*exec.Cmd) {}

func killTree(p *os.Process) error { return p.Kill() }
