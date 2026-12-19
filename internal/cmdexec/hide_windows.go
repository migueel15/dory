//go:build windows

package cmdexec

import (
	"os"
	"os/exec"
	"strconv"
	"syscall"
)

const (
	createNewConsole = 0x00000010
	createNoWindow   = 0x08000000
)

// hide starts the command in a new console window that is hidden from the
// start (CREATE_NEW_CONSOLE + SW_HIDE), never with CREATE_NO_WINDOW: a
// process without a console makes every console program it starts — a git
// shim's real git, opencode's snapshots, shells run by a harness — open a
// visible console window, while descendants of a hidden console inherit it
// and stay invisible. A cancelled command ends with its whole tree:
// Process.Kill alone would leave the MCP servers, shells and tools it
// started running.
func hide(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CreationFlags &^= createNoWindow
	cmd.SysProcAttr.CreationFlags |= createNewConsole
	cmd.SysProcAttr.HideWindow = true

	wrapBatchCmd(cmd)

	if cmd.Cancel != nil {
		cmd.Cancel = func() error { return killTree(cmd.Process) }
	}
}

// wrapBatchCmd rewrites .cmd/.bat invocations to run through %COMSPEC% /d /s /c
// with SysProcAttr.CmdLine so npm shims (opencode.cmd, codex.cmd, npm.cmd, etc.)
// do not fail with ERROR_BAD_EXE_FORMAT when started with a custom command line.
func wrapBatchCmd(cmd *exec.Cmd) {
	target := cmd.Path
	if !isBatchFile(target) && target != "" {
		if lp, err := exec.LookPath(target); err == nil {
			target = lp
		}
	}
	if !isBatchFile(target) {
		return
	}

	comspec := os.Getenv("COMSPEC")
	if comspec == "" {
		comspec = "cmd.exe"
	}
	if lp, err := exec.LookPath(comspec); err == nil {
		comspec = lp
	}

	var args []string
	if len(cmd.Args) > 1 {
		args = cmd.Args[1:]
	}

	cmd.Path = comspec
	cmd.Args = []string{comspec}
	cmd.SysProcAttr.CmdLine = buildBatchCmdLine(comspec, target, args)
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
