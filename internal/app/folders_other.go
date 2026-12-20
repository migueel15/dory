//go:build !windows

package app

import (
	"runtime"

	"github.com/migueel15/dory/internal/cmdexec"
)

func listDrives() []string { return nil }

func normalizeFolderDir(dir string) string { return dir }

func openFolderInOS(dir string) error {
	bin := "xdg-open"
	if runtime.GOOS == "darwin" {
		bin = "open"
	}
	cmd := cmdexec.Command(bin, dir)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}
