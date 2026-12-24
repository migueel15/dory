package main

import "github.com/migueel15/dory/internal/devnode"

// cleanInstances removes the development instances whose worktree is gone.
func cleanInstances() {
	if dir, err := devnode.ThreadsDir(); err == nil {
		devnode.CleanupStale(dir)
	}
}
