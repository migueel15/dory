package devnode

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/migueel15/dory/internal/cmdexec"
)

const hubServiceName = "dory-dev-hub.service"

func hubServicePath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".config", "systemd", "user", hubServiceName), nil
}

func isMainCheckout(dir string) bool {
	gitPath := filepath.Join(dir, ".git")
	info, err := os.Stat(gitPath)
	if err != nil {
		return false
	}
	// Linked worktrees have a .git file; the main checkout has a .git directory.
	return info.IsDir()
}

// InstallHubService installs and enables the systemd user unit for the hub.
func InstallHubService(repoRoot string) error {
	abs, err := filepath.Abs(repoRoot)
	if err != nil {
		return err
	}
	abs = filepath.Clean(abs)
	if !isMainCheckout(abs) {
		return errors.New("dory-dev hub install debe ejecutarse desde el checkout principal de Dory")
	}
	script := filepath.Join(abs, "scripts", "dory-dev")
	if _, err := os.Stat(script); err != nil {
		return fmt.Errorf("no se encuentra %s: %w", script, err)
	}
	unitPath, err := hubServicePath()
	if err != nil {
		return err
	}
	pathEnv := os.Getenv("PATH")
	unit := strings.Join([]string{
		"[Unit]",
		"Description=Dory Dev Hub",
		"After=network.target",
		"",
		"[Service]",
		"Type=simple",
		"WorkingDirectory=" + abs,
		"Environment=PATH=" + pathEnv,
		"ExecStart=" + script + " hub",
		"KillMode=process",
		"Restart=on-failure",
		"RestartSec=3",
		"",
		"[Install]",
		"WantedBy=default.target",
		"",
	}, "\n")
	if err := writeFileAtomic(unitPath, []byte(unit), 0o644); err != nil {
		return err
	}
	if out, err := cmdexec.Command("systemctl", "--user", "daemon-reload").CombinedOutput(); err != nil {
		return fmt.Errorf("systemctl daemon-reload: %w: %s", err, strings.TrimSpace(string(out)))
	}
	if out, err := cmdexec.Command("systemctl", "--user", "enable", "--now", hubServiceName).CombinedOutput(); err != nil {
		return fmt.Errorf("systemctl enable --now %s: %w: %s", hubServiceName, err, strings.TrimSpace(string(out)))
	}
	return nil
}

// UninstallHubService disables, stops, and removes the systemd user unit for the hub.
func UninstallHubService() error {
	unitPath, err := hubServicePath()
	if err != nil {
		return err
	}
	_ = cmdexec.Command("systemctl", "--user", "disable", "--now", hubServiceName).Run()
	if err := os.Remove(unitPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	_ = cmdexec.Command("systemctl", "--user", "daemon-reload").Run()
	return nil
}
