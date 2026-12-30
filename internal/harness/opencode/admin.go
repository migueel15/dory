package opencode

import (
	"context"
	_ "embed"
	"runtime"
	"strings"

	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/harness/kit"
)

func (o OpenCode) Session(ctx context.Context) (bool, string, error) {
	out, err := cmdexec.CommandContext(ctx, o.bin(), "auth", "list").Output()
	lines := 0
	for _, l := range strings.Split(string(out), "\n") {
		if strings.Contains(l, "stored") {
			lines++
		}
	}
	return lines > 0 && err == nil, "", err
}
func (o OpenCode) LoginCommand() []string  { return []string{o.bin(), "auth", "login"} }
func (o OpenCode) LogoutCommand() []string { return []string{o.bin(), "auth", "logout"} }
func (o OpenCode) UpdateCommand() []string { return []string{o.bin(), "upgrade"} }

//go:embed install.ps1
var windowsInstall string

func (OpenCode) InstallCommand() []string {
	if runtime.GOOS == "windows" {
		return []string{"powershell.exe", "-NoProfile", "-NonInteractive", "-Command", windowsInstall}
	}
	return kit.ShellInstall("https://opencode.ai/v2/install", "")
}
