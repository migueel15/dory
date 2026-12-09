package files

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/migueel15/dory/internal/apperr"
)

const (
	// MaxEditable is the maximum file size (2 MiB) loaded into the editor.
	MaxEditable = 2 << 20
	// binaryProbeBytes is the prefix size inspected for NUL bytes / UTF-8.
	binaryProbeBytes = 8192
)

// HashBytes returns the hex-encoded sha256 digest of b.
func HashBytes(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// IsBinary reports whether b looks like binary data (contains a NUL byte in
// the first 8 KiB or is not valid UTF-8).
func IsBinary(b []byte) bool {
	probe := b
	if len(probe) > binaryProbeBytes {
		probe = probe[:binaryProbeBytes]
	}
	if bytes.IndexByte(probe, 0) >= 0 {
		return true
	}
	// If we sliced mid-rune at binaryProbeBytes, trim up to 3 trailing bytes
	// that could be an incomplete UTF-8 sequence.
	if len(b) > binaryProbeBytes {
		for i := 0; i < 3 && len(probe) > 0 && !utf8.Valid(probe); i++ {
			probe = probe[:len(probe)-1]
		}
	}
	return !utf8.Valid(probe)
}

func listDir(root *Root, rel string) ([]Entry, error) {
	abs, err := root.Resolve(rel)
	if err != nil {
		return nil, err
	}
	dirEntries, err := os.ReadDir(abs)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, apperr.New(apperr.NotFound, "directory not found")
		}
		return nil, apperr.Wrap(apperr.Invalid, err, "cannot read directory")
	}

	parentRel, err := root.Rel(abs)
	if err != nil {
		return nil, err
	}

	entries := make([]Entry, 0, len(dirEntries))
	for _, de := range dirEntries {
		name := de.Name()
		entryRel := name
		if parentRel != "" {
			entryRel = parentRel + "/" + name
		}
		kind := "file"
		var size int64
		if de.Type()&os.ModeSymlink != 0 {
			kind = "symlink"
			if info, err := os.Stat(filepath.Join(abs, name)); err == nil {
				if info.IsDir() {
					kind = "dir"
				}
				size = info.Size()
			}
		} else if de.IsDir() {
			kind = "dir"
		} else if info, err := de.Info(); err == nil {
			size = info.Size()
		}
		entries = append(entries, Entry{
			Name:   name,
			Path:   entryRel,
			Kind:   kind,
			Size:   size,
			Hidden: strings.HasPrefix(name, "."),
		})
	}

	sortEntries(entries)
	return entries, nil
}

func sortEntries(entries []Entry) {
	slices.SortFunc(entries, func(a, b Entry) int {
		aDir := a.Kind == "dir"
		bDir := b.Kind == "dir"
		if aDir != bDir {
			if aDir {
				return -1
			}
			return 1
		}
		al := strings.ToLower(a.Name)
		bl := strings.ToLower(b.Name)
		if al != bl {
			return strings.Compare(al, bl)
		}
		return strings.Compare(a.Name, b.Name)
	})
}

func readFile(root *Root, rel string) (File, error) {
	abs, err := root.Resolve(rel)
	if err != nil {
		return File{}, err
	}
	info, err := os.Stat(abs)
	if err != nil {
		if os.IsNotExist(err) {
			return File{}, apperr.New(apperr.NotFound, "file not found")
		}
		return File{}, apperr.Wrap(apperr.Invalid, err, "cannot stat file")
	}
	if info.IsDir() {
		return File{}, apperr.New(apperr.Invalid, "path is a directory")
	}

	canonRel, err := root.Rel(abs)
	if err != nil {
		return File{}, err
	}
	readOnly := isGitInternal(canonRel) || info.Mode().Perm()&0200 == 0

	if info.Size() > MaxEditable {
		return File{
			Path:     canonRel,
			Size:     info.Size(),
			TooLarge: true,
			ReadOnly: true,
		}, nil
	}

	f, err := os.Open(abs)
	if err != nil {
		return File{}, apperr.Wrap(apperr.Invalid, err, "cannot open file")
	}
	defer f.Close()

	data, err := io.ReadAll(io.LimitReader(f, MaxEditable+1))
	if err != nil {
		return File{}, apperr.Wrap(apperr.Internal, err, "cannot read file")
	}
	if int64(len(data)) > MaxEditable {
		return File{
			Path:     canonRel,
			Size:     int64(len(data)),
			TooLarge: true,
			ReadOnly: true,
		}, nil
	}

	version := HashBytes(data)
	if IsBinary(data) {
		return File{
			Path:     canonRel,
			Version:  version,
			Size:     int64(len(data)),
			Binary:   true,
			ReadOnly: true,
		}, nil
	}

	return File{
		Path:     canonRel,
		Content:  string(data),
		Version:  version,
		Size:     int64(len(data)),
		ReadOnly: readOnly,
	}, nil
}

func writeFile(root *Root, rel, content, expectedVersion string) (File, error) {
	if int64(len(content)) > MaxEditable {
		return File{}, apperr.New(apperr.PayloadTooLarge, "file exceeds maximum editable size")
	}
	abs, err := root.ResolveWrite(rel)
	if err != nil {
		return File{}, err
	}
	canonRel, err := root.Rel(abs)
	if err != nil {
		return File{}, err
	}

	mode := os.FileMode(0644)
	if info, err := os.Stat(abs); err == nil {
		if info.IsDir() {
			return File{}, apperr.New(apperr.Invalid, "path is a directory")
		}
		mode = info.Mode().Perm()
		if expectedVersion != "" {
			cur, err := os.ReadFile(abs)
			if err != nil {
				return File{}, apperr.Wrap(apperr.Internal, err, "cannot read current file")
			}
			curVer := HashBytes(cur)
			if curVer != expectedVersion {
				return File{}, apperr.New(apperr.RevisionConflict, "file changed on disk").With("version", curVer)
			}
		}
	} else if !os.IsNotExist(err) {
		return File{}, apperr.Wrap(apperr.Invalid, err, "cannot stat file")
	}

	if err := atomicWrite(abs, []byte(content), mode); err != nil {
		return File{}, apperr.Wrap(apperr.Internal, err, "cannot write file")
	}

	data := []byte(content)
	return File{
		Path:    canonRel,
		Content: content,
		Version: HashBytes(data),
		Size:    int64(len(data)),
	}, nil
}

func atomicWrite(abs string, data []byte, mode os.FileMode) error {
	dir := filepath.Dir(abs)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".dory-tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(mode); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := renameWithRetry(tmpName, abs, runtime.GOOS == "windows"); err != nil {
		return err
	}
	cleanup = false
	return nil
}

var (
	osRename            = os.Rename
	windowsRenameDelays = []time.Duration{
		20 * time.Millisecond,
		30 * time.Millisecond,
		40 * time.Millisecond,
		50 * time.Millisecond,
	}
)

func renameWithRetry(src, dst string, isWindows bool) error {
	if isWindows {
		clearReadOnly(dst)
	}
	err := osRename(src, dst)
	if err == nil || !isWindows {
		return err
	}
	for _, d := range windowsRenameDelays {
		time.Sleep(d)
		clearReadOnly(dst)
		if err = osRename(src, dst); err == nil {
			return nil
		}
	}
	return err
}

func clearReadOnly(path string) {
	if info, err := os.Stat(path); err == nil && info.Mode()&0200 == 0 {
		_ = os.Chmod(path, info.Mode()|0200)
	}
}

func createEntry(root *Root, rel, kind string) (Entry, error) {
	if rel == "" {
		return Entry{}, apperr.New(apperr.Invalid, "path is required")
	}
	if kind != "file" && kind != "dir" {
		return Entry{}, apperr.New(apperr.Invalid, "kind must be file or dir")
	}
	abs, err := root.ResolveWrite(rel)
	if err != nil {
		return Entry{}, err
	}
	if _, err := os.Lstat(abs); err == nil {
		return Entry{}, apperr.New(apperr.Conflict, "path already exists")
	} else if !os.IsNotExist(err) {
		return Entry{}, apperr.Wrap(apperr.Invalid, err, "cannot stat path")
	}

	if kind == "dir" {
		if err := os.MkdirAll(abs, 0755); err != nil {
			return Entry{}, apperr.Wrap(apperr.Internal, err, "cannot create directory")
		}
	} else {
		if err := os.MkdirAll(filepath.Dir(abs), 0755); err != nil {
			return Entry{}, apperr.Wrap(apperr.Internal, err, "cannot create parent directory")
		}
		f, err := os.OpenFile(abs, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
		if err != nil {
			if os.IsExist(err) {
				return Entry{}, apperr.New(apperr.Conflict, "path already exists")
			}
			return Entry{}, apperr.Wrap(apperr.Internal, err, "cannot create file")
		}
		_ = f.Close()
	}

	canonRel, err := root.Rel(abs)
	if err != nil {
		return Entry{}, err
	}
	name := filepath.Base(abs)
	return Entry{
		Name:   name,
		Path:   canonRel,
		Kind:   kind,
		Hidden: strings.HasPrefix(name, "."),
	}, nil
}

func moveEntry(root *Root, fromRel, toRel string) (Entry, error) {
	if fromRel == "" || toRel == "" {
		return Entry{}, apperr.New(apperr.Invalid, "from and to are required")
	}
	fromAbs, err := root.ResolveWrite(fromRel)
	if err != nil {
		return Entry{}, err
	}
	toAbs, err := root.ResolveWrite(toRel)
	if err != nil {
		return Entry{}, err
	}
	if fromAbs == root.Dir() || toAbs == root.Dir() {
		return Entry{}, apperr.New(apperr.Forbidden, "cannot move workspace root")
	}
	info, err := os.Lstat(fromAbs)
	if err != nil {
		if os.IsNotExist(err) {
			return Entry{}, apperr.New(apperr.NotFound, "source path not found")
		}
		return Entry{}, apperr.Wrap(apperr.Invalid, err, "cannot stat source")
	}
	if dstInfo, err := os.Lstat(toAbs); err == nil {
		caseOnly := fromAbs != toAbs && strings.EqualFold(fromAbs, toAbs) && os.SameFile(info, dstInfo)
		if !caseOnly {
			return Entry{}, apperr.New(apperr.Conflict, "destination already exists")
		}
	}
	if err := os.MkdirAll(filepath.Dir(toAbs), 0755); err != nil {
		return Entry{}, apperr.Wrap(apperr.Internal, err, "cannot create destination parent")
	}
	if err := os.Rename(fromAbs, toAbs); err != nil {
		return Entry{}, apperr.Wrap(apperr.Internal, err, "cannot move path")
	}

	canonRel, err := root.Rel(toAbs)
	if err != nil {
		return Entry{}, err
	}
	kind := "file"
	if info.IsDir() {
		kind = "dir"
	} else if info.Mode()&os.ModeSymlink != 0 {
		kind = "symlink"
	}
	name := filepath.Base(toAbs)
	return Entry{
		Name:   name,
		Path:   canonRel,
		Kind:   kind,
		Size:   info.Size(),
		Hidden: strings.HasPrefix(name, "."),
	}, nil
}

func deleteEntry(root *Root, rel string) error {
	if rel == "" {
		return apperr.New(apperr.Forbidden, "cannot delete workspace root")
	}
	abs, err := root.ResolveWrite(rel)
	if err != nil {
		return err
	}
	if abs == root.Dir() {
		return apperr.New(apperr.Forbidden, "cannot delete workspace root")
	}
	if _, err := os.Lstat(abs); err != nil {
		if os.IsNotExist(err) {
			return apperr.New(apperr.NotFound, "path not found")
		}
		return apperr.Wrap(apperr.Invalid, err, "cannot stat path")
	}
	if err := os.RemoveAll(abs); err != nil {
		return apperr.Wrap(apperr.Internal, err, "cannot delete path")
	}
	return nil
}
