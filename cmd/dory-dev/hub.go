//go:build linux

package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/migueel15/dory/internal/devnode"
)

func cmdHub(root string, args []string) int {
	if len(args) == 1 {
		switch args[0] {
		case "install":
			if err := devnode.InstallHubService(root); err != nil {
				fmt.Fprintln(os.Stderr, err)
				return 1
			}
			fmt.Println("servicio dory-dev-hub.service instalado")
			return 0
		case "uninstall":
			if err := devnode.UninstallHubService(); err != nil {
				fmt.Fprintln(os.Stderr, err)
				return 1
			}
			fmt.Println("servicio dory-dev-hub.service desinstalado")
			return 0
		}
	}
	if len(args) != 0 {
		fmt.Fprintln(os.Stderr, "uso: dory-dev hub [install|uninstall]")
		return 2
	}
	h, err := devnode.NewHub(devnode.HubConfig{RepoRoot: root})
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	fmt.Fprintf(os.Stderr, "dory-dev hub escuchando en 127.0.0.1:%d\n", devnode.HubPort)
	if err := h.Serve(ctx); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}
