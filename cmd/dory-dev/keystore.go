//go:build linux

package main

import (
	"context"
	"flag"
	"fmt"
	"os"

	"github.com/migueel15/dory/internal/devnode"
)

func cmdKeystore(_ string, args []string) int {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "uso: dory-dev keystore export|import <ruta> [--force]")
		return 2
	}
	switch args[0] {
	case "export":
		if len(args) != 2 {
			fmt.Fprintln(os.Stderr, "uso: dory-dev keystore export <ruta>")
			return 2
		}
		if err := devnode.ExportKeystore(context.Background(), "", args[1], nil, nil); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		fmt.Printf("clave exportada a %s\n", args[1])
		return 0
	case "import":
		fs := flag.NewFlagSet("keystore import", flag.ContinueOnError)
		force := fs.Bool("force", false, "sustituir la clave existente")
		if err := fs.Parse(args[1:]); err != nil {
			return 2
		}
		if fs.NArg() != 1 {
			fmt.Fprintln(os.Stderr, "uso: dory-dev keystore import [--force] <ruta>")
			return 2
		}
		if err := devnode.ImportKeystore("", fs.Arg(0), *force); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		fmt.Println("clave importada")
		return 0
	default:
		fmt.Fprintf(os.Stderr, "suborden desconocida de keystore: %s\n", args[0])
		fmt.Fprintln(os.Stderr, "uso: dory-dev keystore export|import <ruta> [--force]")
		return 2
	}
}
