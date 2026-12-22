package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// writeFile writes content at path, creating the parent folders and setting
// perm exactly, whatever the umask.
func writeFile(t *testing.T, path, content string, perm os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), perm); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, perm); err != nil {
		t.Fatal(err)
	}
}

func TestIncludedIgnoredWithoutFile(t *testing.T) {
	ctx := context.Background()
	r := repo(t)
	writeFile(t, filepath.Join(r, ".gitignore"), ".env\n", 0o644)
	writeFile(t, filepath.Join(r, ".env"), "secret", 0o600)

	paths, err := IncludedIgnored(ctx, r)
	if err != nil || paths != nil {
		t.Fatalf("paths = %v, err = %v", paths, err)
	}
	res, err := CopyIncluded(ctx, r, t.TempDir())
	if err != nil || res != (CopyResult{}) {
		t.Fatalf("res = %+v, err = %v", res, err)
	}
}

func TestCopyIncludedIgnoredFile(t *testing.T) {
	ctx := context.Background()
	r := repo(t)
	writeFile(t, filepath.Join(r, ".gitignore"), ".env\n", 0o644)
	writeFile(t, filepath.Join(r, WorktreeIncludeFile), ".env\n", 0o644)
	writeFile(t, filepath.Join(r, ".env"), "TOKEN=1\n", 0o600)

	paths, err := IncludedIgnored(ctx, r)
	if err != nil || !slices.Equal(paths, []string{".env"}) {
		t.Fatalf("paths = %v, err = %v", paths, err)
	}
	dir := t.TempDir()
	res, err := CopyIncluded(ctx, r, dir)
	if err != nil || res != (CopyResult{Copied: 1}) {
		t.Fatalf("res = %+v, err = %v", res, err)
	}
	got, err := os.ReadFile(filepath.Join(dir, ".env"))
	if err != nil || string(got) != "TOKEN=1\n" {
		t.Fatalf("content = %q, err = %v", got, err)
	}
	info, err := os.Stat(filepath.Join(dir, ".env"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("perm = %v", info.Mode().Perm())
	}
}

func TestCopyIncludedSkipsTrackedFile(t *testing.T) {
	ctx := context.Background()
	r := repo(t)
	writeFile(t, filepath.Join(r, "README.md"), "hello\n", 0o644)
	writeFile(t, filepath.Join(r, WorktreeIncludeFile), "README.md\n", 0o644)
	git(t, r, "add", "README.md")
	git(t, r, "commit", "-q", "-m", "readme")

	paths, err := IncludedIgnored(ctx, r)
	if err != nil || len(paths) != 0 {
		t.Fatalf("paths = %v, err = %v", paths, err)
	}
	dir := t.TempDir()
	res, err := CopyIncluded(ctx, r, dir)
	if err != nil || res != (CopyResult{}) {
		t.Fatalf("res = %+v, err = %v", res, err)
	}
	if _, err := os.Lstat(filepath.Join(dir, "README.md")); !os.IsNotExist(err) {
		t.Fatalf("tracked file copied: %v", err)
	}
}

func TestCopyIncludedSkipsUndeclaredFile(t *testing.T) {
	ctx := context.Background()
	r := repo(t)
	writeFile(t, filepath.Join(r, ".gitignore"), "node_modules/\n", 0o644)
	writeFile(t, filepath.Join(r, WorktreeIncludeFile), ".env\n", 0o644)
	writeFile(t, filepath.Join(r, "node_modules", "x"), "x\n", 0o644)

	paths, err := IncludedIgnored(ctx, r)
	if err != nil || len(paths) != 0 {
		t.Fatalf("paths = %v, err = %v", paths, err)
	}
	dir := t.TempDir()
	res, err := CopyIncluded(ctx, r, dir)
	if err != nil || res != (CopyResult{}) {
		t.Fatalf("res = %+v, err = %v", res, err)
	}
	if _, err := os.Lstat(filepath.Join(dir, "node_modules", "x")); !os.IsNotExist(err) {
		t.Fatalf("undeclared file copied: %v", err)
	}
}

func TestCopyIncludedNestedDirectory(t *testing.T) {
	ctx := context.Background()
	r := repo(t)
	writeFile(t, filepath.Join(r, ".gitignore"), "config/local/\n", 0o644)
	writeFile(t, filepath.Join(r, WorktreeIncludeFile), "config/local/\n", 0o644)
	writeFile(t, filepath.Join(r, "config", "local", "secret.json"), `{"a":1}`, 0o600)

	paths, err := IncludedIgnored(ctx, r)
	if err != nil || !slices.Equal(paths, []string{"config/local/secret.json"}) {
		t.Fatalf("paths = %v, err = %v", paths, err)
	}
	dir := t.TempDir()
	res, err := CopyIncluded(ctx, r, dir)
	if err != nil || res != (CopyResult{Copied: 1}) {
		t.Fatalf("res = %+v, err = %v", res, err)
	}
	got, err := os.ReadFile(filepath.Join(dir, "config", "local", "secret.json"))
	if err != nil || string(got) != `{"a":1}` {
		t.Fatalf("content = %q, err = %v", got, err)
	}
}

func TestCopyIncludedNegation(t *testing.T) {
	ctx := context.Background()
	r := repo(t)
	writeFile(t, filepath.Join(r, ".gitignore"), "*.log\n", 0o644)
	writeFile(t, filepath.Join(r, WorktreeIncludeFile), "*.log\n!keep.log\n", 0o644)
	writeFile(t, filepath.Join(r, "a.log"), "a\n", 0o644)
	writeFile(t, filepath.Join(r, "keep.log"), "keep\n", 0o644)

	paths, err := IncludedIgnored(ctx, r)
	if err != nil || !slices.Equal(paths, []string{"a.log"}) {
		t.Fatalf("paths = %v, err = %v", paths, err)
	}
	dir := t.TempDir()
	res, err := CopyIncluded(ctx, r, dir)
	if err != nil || res != (CopyResult{Copied: 1}) {
		t.Fatalf("res = %+v, err = %v", res, err)
	}
	if _, err := os.Lstat(filepath.Join(dir, "a.log")); err != nil {
		t.Fatalf("a.log missing: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(dir, "keep.log")); !os.IsNotExist(err) {
		t.Fatalf("negated file copied: %v", err)
	}
}

func TestCopyIncludedSymlink(t *testing.T) {
	ctx := context.Background()
	r := repo(t)
	writeFile(t, filepath.Join(r, ".gitignore"), "link\n", 0o644)
	writeFile(t, filepath.Join(r, WorktreeIncludeFile), "link\n", 0o644)
	if err := os.Symlink("missing-target", filepath.Join(r, "link")); err != nil {
		t.Fatal(err)
	}

	paths, err := IncludedIgnored(ctx, r)
	if err != nil || !slices.Equal(paths, []string{"link"}) {
		t.Fatalf("paths = %v, err = %v", paths, err)
	}
	dir := t.TempDir()
	res, err := CopyIncluded(ctx, r, dir)
	if err != nil || res != (CopyResult{Copied: 1}) {
		t.Fatalf("res = %+v, err = %v", res, err)
	}
	info, err := os.Lstat(filepath.Join(dir, "link"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("not a symlink: %v", info.Mode())
	}
	target, err := os.Readlink(filepath.Join(dir, "link"))
	if err != nil || target != "missing-target" {
		t.Fatalf("target = %q, err = %v", target, err)
	}
}

func TestCopyIncludedKeepsExistingDestination(t *testing.T) {
	ctx := context.Background()
	r := repo(t)
	writeFile(t, filepath.Join(r, ".gitignore"), ".env\n", 0o644)
	writeFile(t, filepath.Join(r, WorktreeIncludeFile), ".env\n", 0o644)
	writeFile(t, filepath.Join(r, ".env"), "new\n", 0o600)

	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, ".env"), "old\n", 0o644)
	res, err := CopyIncluded(ctx, r, dir)
	if err != nil || res != (CopyResult{Skipped: 1}) {
		t.Fatalf("res = %+v, err = %v", res, err)
	}
	got, err := os.ReadFile(filepath.Join(dir, ".env"))
	if err != nil || string(got) != "old\n" {
		t.Fatalf("content = %q, err = %v", got, err)
	}
}

func TestCopyEntryMissingSource(t *testing.T) {
	dir := t.TempDir()
	copied, err := copyEntry(t.Context(), filepath.Join(dir, "missing"), filepath.Join(dir, "dst"))
	if copied || err != nil {
		t.Fatalf("copied = %v, err = %v", copied, err)
	}
	if _, err := os.Lstat(filepath.Join(dir, "dst")); !os.IsNotExist(err) {
		t.Fatalf("destination created: %v", err)
	}
}

func TestSafeRelPath(t *testing.T) {
	valid := []string{".env", "config/local/secret.json", "a/b.txt"}
	for _, p := range valid {
		if !safeRelPath(p) {
			t.Errorf("safeRelPath(%q) = false, want true", p)
		}
	}
	invalid := []string{"", "/etc/passwd", "../secret", "a/../b", `a\b`, `..\secret`, `\\server\share\file`, `C:foo`, `c:bar/baz`, `C:\foo`}
	for _, p := range invalid {
		if safeRelPath(p) {
			t.Errorf("safeRelPath(%q) = true, want false", p)
		}
	}
}

func TestCancelledCopyLeavesNoPartialFile(t *testing.T) {
	dir := t.TempDir()
	src, dst := filepath.Join(dir, "source"), filepath.Join(dir, "copy")
	writeFile(t, src, "content", 0o600)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if copied, err := copyFile(ctx, src, dst, 0o600); copied || !errors.Is(err, context.Canceled) {
		t.Fatalf("copied = %v, error = %v", copied, err)
	}
	if _, err := os.Stat(dst); !os.IsNotExist(err) {
		t.Fatalf("partial copy left at %s: %v", dst, err)
	}
}
