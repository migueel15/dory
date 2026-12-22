package files

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
)

// absolutePath returns the cleaned absolute path that path names, expanding ~.
// Network paths (\\server\share) are left out: opening one would send the
// credentials of the user to that server.
func absolutePath(path string) (string, bool) {
	if rest, ok := strings.CutPrefix(filepath.ToSlash(path), "~/"); ok {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", false
		}
		return filepath.Join(home, rest), true
	}
	if !filepath.IsAbs(path) || strings.HasPrefix(filepath.VolumeName(path), `\\`) || strings.HasPrefix(filepath.VolumeName(path), "//") {
		return "", false
	}
	return filepath.Clean(path), true
}

// relative returns abs relative to the root when it is inside.
func (r *Root) relative(abs string) (string, bool) {
	if real, err := filepath.EvalSymlinks(abs); err == nil {
		abs = real
	}
	rel, err := r.Rel(abs)
	return rel, err == nil
}

// readOutside reads a file of the computer that is not in the workspace.
func readOutside(abs string) (File, error) {
	info, err := os.Stat(abs)
	if os.IsNotExist(err) {
		return File{}, apperr.New(apperr.NotFound, "file not found")
	}
	if err != nil {
		return File{}, apperr.Wrap(apperr.Invalid, err, "cannot stat file")
	}
	// Reading a device or a pipe could block or never end.
	if !info.IsDir() && !info.Mode().IsRegular() {
		return File{}, apperr.New(apperr.Invalid, "path is not a regular file")
	}
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return File{}, apperr.Wrap(apperr.Invalid, err, "cannot resolve path")
	}
	root, err := NewRoot(filepath.Dir(real))
	if err != nil {
		return File{}, err
	}
	f, err := readFile(root, filepath.Base(real))
	f.Path = filepath.ToSlash(abs)
	f.ReadOnly = true
	return f, err
}
