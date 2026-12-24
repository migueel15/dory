//go:build !linux

package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Fprintln(os.Stderr, "dory-dev solo funciona en Linux")
	os.Exit(1)
}
