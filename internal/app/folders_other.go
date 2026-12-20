//go:build !windows

package app

import (
	"os/exec"
	"runtime"
)

func listDrives() []string { return nil }

func normalizeFolderDir(dir string) string { return dir }

func openFolderInOS(dir string) error {
	bin := "xdg-open"
	if runtime.GOOS == "darwin" {
		bin = "open"
	}
	cmd := exec.Command(bin, dir)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}
