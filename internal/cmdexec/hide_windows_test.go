//go:build windows

package cmdexec

import (
	"os/exec"
	"strings"
	"syscall"
	"testing"
)

func TestHideMergesSysProcAttr(t *testing.T) {
	const existingFlag = 0x00000200 // CREATE_NEW_PROCESS_GROUP
	cmd := &exec.Cmd{
		Path: `C:\Windows\System32\whoami.exe`,
		Args: []string{"whoami"},
		SysProcAttr: &syscall.SysProcAttr{
			CreationFlags:    existingFlag,
			NoInheritHandles: true,
		},
	}

	hide(cmd)

	if cmd.SysProcAttr == nil {
		t.Fatal("SysProcAttr is nil")
	}
	if !cmd.SysProcAttr.HideWindow {
		t.Error("HideWindow = false, want true")
	}
	if cmd.SysProcAttr.CreationFlags&createNewConsole == 0 {
		t.Errorf("CreationFlags = %#x, missing createNewConsole (%#x)", cmd.SysProcAttr.CreationFlags, createNewConsole)
	}
	if cmd.SysProcAttr.CreationFlags&createNoWindow != 0 {
		t.Errorf("CreationFlags = %#x, unexpected createNoWindow (%#x)", cmd.SysProcAttr.CreationFlags, createNoWindow)
	}
	if cmd.SysProcAttr.CreationFlags&existingFlag == 0 {
		t.Errorf("CreationFlags = %#x, lost existingFlag (%#x)", cmd.SysProcAttr.CreationFlags, existingFlag)
	}
	if !cmd.SysProcAttr.NoInheritHandles {
		t.Error("NoInheritHandles = false, want preserved true")
	}
	if cmd.SysProcAttr.CmdLine != "" {
		t.Errorf("CmdLine = %q, want empty for non-batch executable", cmd.SysProcAttr.CmdLine)
	}
}

func TestHideWrapsBatchCommand(t *testing.T) {
	t.Setenv("COMSPEC", `C:\Windows\System32\cmd.exe`)
	cmd := &exec.Cmd{
		Path: `C:\Program Files\nodejs\opencode.cmd`,
		Args: []string{"opencode", "--version", "hello world"},
	}

	hide(cmd)

	if !strings.HasSuffix(strings.ToLower(cmd.Path), "cmd.exe") {
		t.Errorf("cmd.Path = %q, want cmd.exe", cmd.Path)
	}
	if cmd.SysProcAttr == nil {
		t.Fatal("SysProcAttr is nil")
	}
	if !cmd.SysProcAttr.HideWindow || cmd.SysProcAttr.CreationFlags&createNewConsole == 0 || cmd.SysProcAttr.CreationFlags&createNoWindow != 0 {
		t.Errorf("expected HideWindow=true, createNewConsole and no createNoWindow, got %+v", cmd.SysProcAttr)
	}
	wantSubstr := `/d /s /c ""C:\Program Files\nodejs\opencode.cmd" --version "hello world""`
	if !strings.Contains(cmd.SysProcAttr.CmdLine, wantSubstr) {
		t.Errorf("CmdLine = %q, want substring %q", cmd.SysProcAttr.CmdLine, wantSubstr)
	}
}
