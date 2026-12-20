//go:build windows

package app

import (
	"github.com/migueel15/dory/internal/cmdexec"
	"golang.org/x/sys/windows"
)

// listDrives returns the available logical drive roots (e.g. "C:\", "D:\").
func listDrives() []string {
	mask, err := windows.GetLogicalDrives()
	if err != nil || mask == 0 {
		return nil
	}
	var drives []string
	for i := 0; i < 26; i++ {
		if mask&(1<<uint(i)) != 0 {
			drives = append(drives, string(rune('A'+i))+`:\`)
		}
	}
	return drives
}

// normalizeFolderDir ensures a bare drive letter like "C:" refers to the drive
// root ("C:\") instead of the process's current directory on that drive.
func normalizeFolderDir(dir string) string {
	if len(dir) == 2 && dir[1] == ':' && ((dir[0] >= 'A' && dir[0] <= 'Z') || (dir[0] >= 'a' && dir[0] <= 'z')) {
		return dir + `\`
	}
	return dir
}

func openFolderInOS(dir string) error {
	cmd := cmdexec.Command("explorer.exe", dir)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}
