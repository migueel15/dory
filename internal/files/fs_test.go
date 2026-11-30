package files

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/apperr"
)

func TestWriteOptimisticAndPermissions(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "script.sh")
	if err := os.WriteFile(p, []byte("#!/bin/sh\necho 1\n"), 0755); err != nil {
		t.Fatal(err)
	}
	root, err := NewRoot(dir)
	if err != nil {
		t.Fatal(err)
	}

	f, err := readFile(root, "script.sh")
	if err != nil {
		t.Fatalf("readFile: %v", err)
	}

	// Write with stale version -> RevisionConflict.
	_, err = writeFile(root, "script.sh", "new", "deadbeef")
	var ae *apperr.Error
	if !errors.As(err, &ae) || ae.Code != apperr.RevisionConflict {
		t.Fatalf("expected RevisionConflict, got %v", err)
	}
	if ae.Params["version"] != f.Version {
		t.Fatalf("expected version %q in params, got %v", f.Version, ae.Params["version"])
	}

	// Write with matching version -> succeeds and preserves 0755.
	updated, err := writeFile(root, "script.sh", "#!/bin/sh\necho 2\n", f.Version)
	if err != nil {
		t.Fatalf("writeFile: %v", err)
	}
	if updated.Version == f.Version {
		t.Fatalf("expected new version")
	}
	info, err := os.Stat(p)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0755 {
		t.Fatalf("expected mode 0755, got %o", info.Mode().Perm())
	}
}

func TestBinaryAndTooLarge(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "bin.dat"), []byte{0x89, 'P', 'N', 'G', 0x00, 0x01}, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "big.txt"), bytes.Repeat([]byte("a"), MaxEditable+10), 0644); err != nil {
		t.Fatal(err)
	}
	root, err := NewRoot(dir)
	if err != nil {
		t.Fatal(err)
	}

	bf, err := readFile(root, "bin.dat")
	if err != nil {
		t.Fatalf("readFile bin: %v", err)
	}
	if !bf.Binary || bf.Content != "" || !bf.ReadOnly {
		t.Fatalf("expected binary readonly empty content, got %+v", bf)
	}

	lf, err := readFile(root, "big.txt")
	if err != nil {
		t.Fatalf("readFile big: %v", err)
	}
	if !lf.TooLarge || lf.Content != "" || !lf.ReadOnly {
		t.Fatalf("expected too_large readonly empty content, got %+v", lf)
	}
}

func TestCreateMoveDeleteAndList(t *testing.T) {
	dir := t.TempDir()
	root, err := NewRoot(dir)
	if err != nil {
		t.Fatal(err)
	}

	if _, err := createEntry(root, "src", "dir"); err != nil {
		t.Fatalf("create dir: %v", err)
	}
	if _, err := createEntry(root, "src/b.go", "file"); err != nil {
		t.Fatalf("create file: %v", err)
	}
	if _, err := createEntry(root, ".hidden", "file"); err != nil {
		t.Fatalf("create hidden: %v", err)
	}
	// Duplicate -> Conflict.
	if _, err := createEntry(root, "src/b.go", "file"); !errors.Is(err, apperr.New(apperr.Conflict, "")) {
		t.Fatalf("expected Conflict, got %v", err)
	}

	entries, err := listDir(root, "")
	if err != nil {
		t.Fatalf("listDir: %v", err)
	}
	if len(entries) != 2 || entries[0].Name != "src" || entries[0].Kind != "dir" || entries[1].Name != ".hidden" || !entries[1].Hidden {
		t.Fatalf("unexpected entries: %+v", entries)
	}

	moved, err := moveEntry(root, "src/b.go", "src/a.go")
	if err != nil {
		t.Fatalf("moveEntry: %v", err)
	}
	if moved.Path != "src/a.go" {
		t.Fatalf("unexpected moved path: %+v", moved)
	}

	if err := deleteEntry(root, "src"); err != nil {
		t.Fatalf("deleteEntry: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "src")); !os.IsNotExist(err) {
		t.Fatalf("expected src to be deleted")
	}
}
