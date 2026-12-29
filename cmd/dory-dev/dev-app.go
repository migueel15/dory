package main

import (
	"context"
	"fmt"
	"os"

	"github.com/migueel15/dory/internal/devnode"
)

// cmdDevApp builds Dory Dev the same way the hub does, so the installed APK
// carries the fingerprint the app compares against, and prints its path.
func cmdDevApp(root string, args []string) int {
	if len(args) != 0 {
		fmt.Fprintln(os.Stderr, "uso: dory-dev dev-app")
		return 2
	}
	res, err := devnode.BuildAPK(context.Background(), root, devnode.VariantDevserver, nil)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	fmt.Println(res.APK)
	return 0
}
