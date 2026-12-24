//go:build linux

package main

import (
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/migueel15/dory/internal/devnode"
)

type subcommand func(root string, args []string) int

var subcommands = map[string]subcommand{
	"run":     cmdRun,
	"status":  cmdStatus,
	"restart": cmdRestart,
	"stop":    cmdStop,
}

func main() {
	os.Exit(dispatch(os.Args[1:]))
}

func dispatch(args []string) int {
	if len(args) == 0 {
		usage()
		return 2
	}
	cmd, ok := subcommands[args[0]]
	if !ok {
		fmt.Fprintf(os.Stderr, "orden desconocida: %s\n", args[0])
		usage()
		return 2
	}
	root := os.Getenv("DORY_DEV_ROOT")
	if root == "" {
		cwd, err := os.Getwd()
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		root = cwd
	}
	return cmd(root, args[1:])
}

func usage() {
	fmt.Fprintln(os.Stderr, `uso: dory-dev <orden>

  run                    arranca el núcleo y Vite de este worktree
  status [--wait] [--timeout 120s]   muestra el estado de la instancia
  restart                recompila y reinicia el núcleo
  stop                   detiene la instancia`)
}

func supervisor(root string) (*devnode.Supervisor, error) {
	return devnode.NewSupervisor(root)
}

func cmdRun(root string, args []string) int {
	if len(args) != 0 {
		usage()
		return 2
	}
	s, err := supervisor(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return s.Run()
}

func cmdStatus(root string, args []string) int {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	wait := fs.Bool("wait", false, "esperar a ready o failed")
	timeout := fs.Duration("timeout", 120*time.Second, "tiempo máximo de espera")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() != 0 {
		usage()
		return 2
	}
	s, err := supervisor(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return s.Status(*wait, *timeout, os.Stdout)
}

func cmdRestart(root string, args []string) int {
	if len(args) != 0 {
		usage()
		return 2
	}
	s, err := supervisor(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if err := s.Restart(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	fmt.Println("reiniciado")
	return 0
}

func cmdStop(root string, args []string) int {
	if len(args) != 0 {
		usage()
		return 2
	}
	s, err := supervisor(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if err := s.Stop(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	fmt.Println("detenido")
	return 0
}
