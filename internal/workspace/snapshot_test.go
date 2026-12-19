package workspace

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestTurnSnapshotDiff(t *testing.T) {
	dir := t.TempDir()
	ctx := context.Background()
	git(t, dir, "init", "-q", "-b", "main")
	writeFile(t, filepath.Join(dir, "a.txt"), "1\n2\n", 0o644)
	git(t, dir, "add", ".")
	git(t, dir, "commit", "-qm", "x")
	base := Snapshot(ctx, dir)
	writeFile(t, filepath.Join(dir, "a.txt"), "1\n3\n", 0o644)
	writeFile(t, filepath.Join(dir, "new.txt"), "n\n", 0o644)
	files := TreeChanges(ctx, dir, base, Snapshot(ctx, dir))
	if len(files) != 2 || files[0].Path != "a.txt" || files[0].Added != 1 || files[0].Removed != 1 || files[1].Path != "new.txt" || files[1].Change != "add" {
		t.Fatalf("got %+v", files)
	}
	if out := gitOutput(t, dir, "status", "--porcelain"); out != " M a.txt\n?? new.txt" {
		t.Fatalf("index touched: %s", out)
	}
}

func TestRestoreSnapshot(t *testing.T) {
	dir := t.TempDir()
	ctx := context.Background()
	git(t, dir, "init", "-q", "-b", "main")
	write := func(name, s string) { writeFile(t, filepath.Join(dir, name), s, 0o644) }
	write("a.txt", "1\n")
	write("gone.txt", "g\n")
	root := RepoRoot(ctx, dir)
	KeepSnapshot(ctx, root, "th", "run1", Snapshot(ctx, root))
	write("a.txt", "2\n")
	write("new.txt", "n\n")
	if err := os.Remove(filepath.Join(dir, "gone.txt")); err != nil {
		t.Fatal(err)
	}
	snap, ok := SnapshotAt(ctx, root, "th", "", time.Now())
	if !ok {
		t.Fatal("snapshot not found by time")
	}
	if err := RestoreSnapshot(ctx, root, snap.Ref); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "a.txt")); string(b) != "1\n" {
		t.Fatalf("a.txt = %q", b)
	}
	if _, err := os.Stat(filepath.Join(dir, "new.txt")); !os.IsNotExist(err) {
		t.Fatal("new.txt kept")
	}
	if b, err := os.ReadFile(filepath.Join(dir, "gone.txt")); err != nil || string(b) != "g\n" {
		t.Fatalf("gone.txt = %q: %v", b, err)
	}
	DropSnapshots(ctx, root, "th", 0)
	if _, ok := SnapshotAt(ctx, root, "th", "run1", time.Time{}); ok {
		t.Fatal("ref kept")
	}
}
