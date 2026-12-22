package files

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
)

// Root confines every file operation to a single directory tree.
type Root struct {
	dir string // canonical (symlinks resolved), absolute, cleaned
}

// NewRoot returns a Root for dir, resolving symlinks on dir itself.
func NewRoot(dir string) (*Root, error) {
	if dir == "" {
		return nil, apperr.New(apperr.NotFound, "thread has no workspace folder").With("reason", "no_folder")
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, apperr.Wrap(apperr.Invalid, err, "invalid workspace root")
	}
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, apperr.New(apperr.NotFound, "workspace folder does not exist").With("reason", "no_folder")
		}
		return nil, apperr.Wrap(apperr.Invalid, err, "cannot resolve workspace root")
	}
	info, err := os.Stat(real)
	if err != nil || !info.IsDir() {
		return nil, apperr.New(apperr.NotFound, "workspace root is not a directory").With("reason", "no_folder")
	}
	return &Root{dir: filepath.Clean(real)}, nil
}

// Dir returns the canonical root directory path.
func (r *Root) Dir() string { return r.dir }

// Resolve validates rel as a relative path inside the root and returns its
// absolute path on disk. It rejects absolute paths, ".." escapes, NUL bytes,
// and symlinks that point outside the root.
// If the target does not yet exist, its deepest existing ancestor is checked.
func (r *Root) Resolve(rel string) (string, error) {
	if strings.ContainsRune(rel, '\x00') {
		return "", apperr.New(apperr.Invalid, "invalid path")
	}
	// Normalize slashes and reject absolute paths.
	norm := strings.ReplaceAll(rel, "\\", "/")
	if strings.HasPrefix(norm, "/") || filepath.IsAbs(rel) {
		return "", apperr.New(apperr.Invalid, "path must be relative")
	}
	// Reject any ".." segment before cleaning so "a/../../b" can't sneak through,
	// and validate each segment against Windows-invalid names.
	for _, seg := range strings.Split(norm, "/") {
		if seg == ".." {
			return "", apperr.New(apperr.Forbidden, "path escapes workspace")
		}
		if seg == "" || seg == "." {
			continue
		}
		if err := validatePathSegment(seg); err != nil {
			return "", err
		}
	}
	cleaned := filepath.Clean(filepath.FromSlash(norm))
	if cleaned == "." || cleaned == "" {
		return r.dir, nil
	}
	if cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(filepath.Separator)) {
		return "", apperr.New(apperr.Forbidden, "path escapes workspace")
	}
	candidate := filepath.Join(r.dir, cleaned)

	// Walk up until we find an existing path and verify EvalSymlinks stays inside r.dir.
	resolved, err := r.evalWithin(candidate)
	if err != nil {
		return "", err
	}
	return resolved, nil
}

// ResolveWrite is like Resolve, but also forbids modifying anything inside .git/.
func (r *Root) ResolveWrite(rel string) (string, error) {
	abs, err := r.Resolve(rel)
	if err != nil {
		return "", err
	}
	canonRel, err := r.Rel(abs)
	if err != nil {
		return "", err
	}
	if isGitInternal(canonRel) {
		return "", apperr.New(apperr.Forbidden, "cannot modify files inside .git")
	}
	return abs, nil
}

// Rel converts an absolute path inside the root to a slash-separated relative path.
func (r *Root) Rel(abs string) (string, error) {
	rel, err := filepath.Rel(r.dir, filepath.Clean(abs))
	if err != nil {
		return "", apperr.Wrap(apperr.Forbidden, err, "path outside workspace")
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", apperr.New(apperr.Forbidden, "path escapes workspace")
	}
	if rel == "." {
		return "", nil
	}
	return filepath.ToSlash(rel), nil
}

func (r *Root) evalWithin(candidate string) (string, error) {
	// Fast path: candidate exists.
	if real, err := filepath.EvalSymlinks(candidate); err == nil {
		if !r.contains(real) {
			return "", apperr.New(apperr.Forbidden, "symlink escapes workspace")
		}
		return real, nil
	} else if !os.IsNotExist(err) {
		return "", apperr.Wrap(apperr.Invalid, err, "cannot resolve path")
	}

	// Target does not exist yet: walk up to the deepest existing ancestor.
	var tail []string
	cur := candidate
	for {
		parent := filepath.Dir(cur)
		tail = append(tail, filepath.Base(cur))
		if parent == cur {
			return "", apperr.New(apperr.Forbidden, "path escapes workspace")
		}
		cur = parent
		real, err := filepath.EvalSymlinks(cur)
		if err == nil {
			if !r.contains(real) {
				return "", apperr.New(apperr.Forbidden, "symlink escapes workspace")
			}
			// Re-append tail in reverse order.
			out := real
			for i := len(tail) - 1; i >= 0; i-- {
				out = filepath.Join(out, tail[i])
			}
			if !r.contains(out) {
				return "", apperr.New(apperr.Forbidden, "path escapes workspace")
			}
			return out, nil
		}
		if !os.IsNotExist(err) {
			return "", apperr.Wrap(apperr.Invalid, err, "cannot resolve path")
		}
	}
}

func (r *Root) contains(abs string) bool {
	c := filepath.Clean(abs)
	if c == r.dir {
		return true
	}
	// The root of a drive (D:\) already ends in a separator.
	return strings.HasPrefix(c, strings.TrimSuffix(r.dir, string(filepath.Separator))+string(filepath.Separator))
}

func isGitInternal(rel string) bool {
	return rel == ".git" || strings.HasPrefix(rel, ".git/")
}

func validatePathSegment(seg string) error {
	if strings.ContainsRune(seg, ':') {
		return apperr.New(apperr.Invalid, "invalid path")
	}
	if strings.HasSuffix(seg, ".") || strings.HasSuffix(seg, " ") {
		return apperr.New(apperr.Invalid, "invalid path")
	}
	base := seg
	if dot := strings.IndexByte(base, '.'); dot >= 0 {
		base = base[:dot]
	}
	base = strings.ToUpper(strings.TrimRight(base, " "))
	if isWindowsReservedName(base) {
		return apperr.New(apperr.Invalid, "invalid path")
	}
	return nil
}

func isWindowsReservedName(upper string) bool {
	switch upper {
	case "CON", "PRN", "AUX", "NUL":
		return true
	}
	if len(upper) == 4 && (strings.HasPrefix(upper, "COM") || strings.HasPrefix(upper, "LPT")) {
		return upper[3] >= '1' && upper[3] <= '9'
	}
	return false
}
