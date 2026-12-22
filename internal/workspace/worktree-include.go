package workspace

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

// WorktreeIncludeFile is the file at the root of a repository that lists the
// ignored files a new worktree copies from the main checkout.
const WorktreeIncludeFile = ".worktreeinclude"

// CopyResult counts what CopyIncluded did with the files of a repository.
type CopyResult struct {
	Copied  int `json:"copied"`
	Skipped int `json:"skipped"`
}

// IncludedIgnored lists the files of repo that git ignores and that
// .worktreeinclude also matches, sorted and relative to the repository root.
// A repository without .worktreeinclude copies nothing.
func IncludedIgnored(ctx context.Context, repo string) ([]string, error) {
	if _, err := os.Stat(filepath.Join(repo, WorktreeIncludeFile)); errors.Is(err, os.ErrNotExist) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	ignored, err := ignoredFiles(ctx, repo, "--exclude-standard")
	if err != nil {
		return nil, err
	}
	included, err := ignoredFiles(ctx, repo, "--exclude-from="+WorktreeIncludeFile)
	if err != nil {
		return nil, err
	}
	paths := make([]string, 0, len(ignored))
	for rel := range ignored {
		if _, ok := included[rel]; !ok || !safeRelPath(rel) {
			continue
		}
		paths = append(paths, rel)
	}
	slices.Sort(paths)
	return paths, nil
}

// ignoredFiles returns the ignored files of repo matching the given exclusion
// sources, as a set keyed by their slash-separated relative path.
func ignoredFiles(ctx context.Context, repo, exclude string) (map[string]struct{}, error) {
	out, err := Run(ctx, repo, "ls-files", "--others", "--ignored", exclude, "-z")
	if err != nil {
		return nil, err
	}
	paths := map[string]struct{}{}
	for _, rel := range strings.Split(string(out), "\x00") {
		if rel != "" {
			paths[rel] = struct{}{}
		}
	}
	return paths, nil
}

// safeRelPath rejects the paths that could escape the destination: absolute
// paths, backslashes, Windows drive-letter paths, and parent components.
func safeRelPath(rel string) bool {
	if rel == "" || strings.Contains(rel, "\\") || filepath.IsAbs(rel) || strings.HasPrefix(rel, "/") || !filepath.IsLocal(rel) {
		return false
	}
	if len(rel) >= 2 && rel[1] == ':' && ((rel[0] >= 'a' && rel[0] <= 'z') || (rel[0] >= 'A' && rel[0] <= 'Z')) {
		return false
	}
	for _, part := range strings.Split(rel, "/") {
		if part == ".." {
			return false
		}
	}
	return true
}

// CopyIncluded copies the files listed by IncludedIgnored from repo to dir,
// keeping their relative layout. Existing files at dir are never overwritten.
func CopyIncluded(ctx context.Context, repo, dir string) (CopyResult, error) {
	paths, err := IncludedIgnored(ctx, repo)
	if err != nil {
		return CopyResult{}, err
	}
	var res CopyResult
	for _, rel := range paths {
		if err := ctx.Err(); err != nil {
			return res, err
		}
		src := filepath.Join(repo, filepath.FromSlash(rel))
		dst := filepath.Join(dir, filepath.FromSlash(rel))
		copied, err := copyEntry(ctx, src, dst)
		if err != nil {
			return res, err
		}
		if copied {
			res.Copied++
		} else {
			res.Skipped++
		}
	}
	return res, nil
}

// copyEntry copies a regular file or a symlink from src to dst, creating the
// parent folders of dst. It reports false without an error when there is
// nothing to copy: the source is gone, the destination exists, or the source
// is not a file.
func copyEntry(ctx context.Context, src, dst string) (copied bool, err error) {
	info, err := os.Lstat(src)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	if _, err := os.Lstat(dst); err == nil {
		return false, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return false, err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return false, err
	}
	switch {
	case info.Mode()&os.ModeSymlink != 0:
		target, err := os.Readlink(src)
		if err != nil {
			return false, err
		}
		if err := os.Symlink(target, dst); err != nil {
			if runtime.GOOS == "windows" {
				if targetInfo, statErr := os.Stat(src); statErr == nil && targetInfo.Mode().IsRegular() {
					return copyFile(ctx, src, dst, targetInfo.Mode().Perm())
				}
				return false, nil
			}
			return false, err
		}
		return true, nil
	case info.Mode().IsRegular():
		return copyFile(ctx, src, dst, info.Mode().Perm())
	default:
		return false, nil
	}
}

// copyFile copies the regular file src to dst with perm, removing dst when the
// copy fails so no partial file is left behind.
func copyFile(ctx context.Context, src, dst string, perm os.FileMode) (bool, error) {
	in, err := os.Open(src)
	if err != nil {
		return false, err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
	if err != nil {
		return false, err
	}
	// Check cancellation between chunks, including for a single large file.
	_, copyErr := io.Copy(out, copyReader{ctx, in})
	chmodErr := os.Chmod(dst, perm)
	closeErr := out.Close()
	if err := errors.Join(copyErr, chmodErr, closeErr); err != nil {
		os.Remove(dst)
		return false, err
	}
	return true, nil
}

type copyReader struct {
	ctx context.Context
	io.Reader
}

func (r copyReader) Read(b []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.Reader.Read(b)
}
