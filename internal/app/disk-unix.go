//go:build linux || darwin

package app

import "syscall"

// diskSpace returns the free and total bytes of the disk that holds dir.
func diskSpace(dir string) (free, total int64) {
	var s syscall.Statfs_t
	if syscall.Statfs(dir, &s) != nil {
		return 0, 0
	}
	return int64(s.Bavail) * int64(s.Bsize), int64(s.Blocks) * int64(s.Bsize)
}
