package files

import (
	"bytes"
	"context"
	"io"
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

// location is where a requested path is on disk. shown is relative to the
// workspace, or absolute when the file is outside.
type location struct {
	abs, shown string
	outside    bool
}

func (s *Service) locate(ctx context.Context, threadID, path string) (location, error) {
	r, rootErr := s.root(ctx, threadID)
	inside := func(rel string) (location, error) {
		abs, err := r.Resolve(rel)
		if err != nil {
			return location{}, err
		}
		shown, err := r.Rel(abs)
		return location{abs: abs, shown: shown}, err
	}
	abs, ok := absolutePath(path)
	if !ok {
		if rootErr != nil {
			return location{}, rootErr
		}
		rel := strings.TrimLeft(filepath.ToSlash(path), "/")
		loc, err := inside(rel)
		if apperr.CodeOf(err) != apperr.Forbidden {
			return loc, err
		}
		// "../other/a.md", or a link that leads outside, starts from the
		// folder where the agent works.
		abs = filepath.Join(r.Dir(), filepath.FromSlash(rel))
	}
	if rootErr == nil {
		if rel, ok := r.relative(abs); ok {
			return inside(rel)
		}
		if _, err := os.Stat(abs); os.IsNotExist(err) {
			// "/docs/a.md" may be written from the root of the repository.
			if loc, err := inside(strings.TrimLeft(filepath.ToSlash(path), "/")); err == nil {
				if _, err := os.Stat(loc.abs); err == nil {
					return loc, nil
				}
			}
		}
	}
	return location{abs: abs, shown: filepath.ToSlash(abs), outside: true}, nil
}

func readPDF(abs string, limit int64) ([]byte, error) {
	info, err := statFile(abs)
	if err != nil {
		return nil, err
	}
	if info.Size() > limit {
		return nil, apperr.New(apperr.PayloadTooLarge, "PDF exceeds the maximum size")
	}
	f, err := os.Open(abs)
	if err != nil {
		return nil, apperr.Wrap(apperr.Invalid, err, "cannot open file")
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, apperr.Wrap(apperr.Internal, err, "cannot read file")
	}
	if int64(len(raw)) > limit {
		return nil, apperr.New(apperr.PayloadTooLarge, "PDF exceeds the maximum size")
	}
	if !bytes.HasPrefix(raw, []byte("%PDF-")) {
		return nil, apperr.New(apperr.Invalid, "file is not a valid PDF")
	}
	return raw, nil
}

// statFile checks that abs is a regular file: reading a device or a pipe could
// block or never end.
func statFile(abs string) (os.FileInfo, error) {
	info, err := os.Stat(abs)
	switch {
	case os.IsNotExist(err):
		return nil, apperr.New(apperr.NotFound, "file not found")
	case err != nil:
		return nil, apperr.Wrap(apperr.Invalid, err, "cannot stat file")
	case info.IsDir():
		return nil, apperr.New(apperr.Invalid, "path is a directory")
	case !info.Mode().IsRegular():
		return nil, apperr.New(apperr.Invalid, "path is not a regular file")
	}
	return info, nil
}
