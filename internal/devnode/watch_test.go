package devnode

import (
	"context"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func writeWatchFile(t *testing.T, root, rel, content string) {
	t.Helper()
	full := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", rel, err)
	}
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", rel, err)
	}
}

func TestWatchSourcesBurstDebouncesToSingleCall(t *testing.T) {
	root := t.TempDir()
	writeWatchFile(t, root, "internal/app/main.go", "package app\n")

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var calls atomic.Int32
	done := make(chan struct{})
	go func() {
		defer close(done)
		watchSources(ctx, root, 15*time.Millisecond, 60*time.Millisecond, func() {
			calls.Add(1)
		})
	}()

	time.Sleep(30 * time.Millisecond)
	writeWatchFile(t, root, "internal/app/main.go", "package app // 1\n")
	time.Sleep(25 * time.Millisecond)
	writeWatchFile(t, root, "internal/app/main.go", "package app // 2\n")
	time.Sleep(25 * time.Millisecond)
	writeWatchFile(t, root, "internal/app/main.go", "package app // 3\n")

	time.Sleep(150 * time.Millisecond)
	cancel()
	<-done

	if got := calls.Load(); got != 1 {
		t.Fatalf("expected 1 callback for burst of changes, got %d", got)
	}
}

func TestWatchSourcesDetectsNewAndDeletedFiles(t *testing.T) {
	root := t.TempDir()
	writeWatchFile(t, root, "go.mod", "module example.com/test\n")

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	fired := make(chan struct{}, 4)
	done := make(chan struct{})
	go func() {
		defer close(done)
		watchSources(ctx, root, 15*time.Millisecond, 30*time.Millisecond, func() {
			fired <- struct{}{}
		})
	}()

	time.Sleep(25 * time.Millisecond)
	writeWatchFile(t, root, "internal/db/schema.sql", "CREATE TABLE t (id INT);\n")
	select {
	case <-fired:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for new file change")
	}

	if err := os.Remove(filepath.Join(root, "internal", "db", "schema.sql")); err != nil {
		t.Fatalf("remove file: %v", err)
	}
	select {
	case <-fired:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for deleted file change")
	}

	cancel()
	<-done
}

func TestWatchSourcesIgnoresExcludedPaths(t *testing.T) {
	root := t.TempDir()
	writeWatchFile(t, root, "web/embed.go", "package web\n")

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var calls atomic.Int32
	done := make(chan struct{})
	go func() {
		defer close(done)
		watchSources(ctx, root, 15*time.Millisecond, 25*time.Millisecond, func() {
			calls.Add(1)
		})
	}()

	time.Sleep(25 * time.Millisecond)
	writeWatchFile(t, root, "internal/app/foo_test.go", "package app\n")
	writeWatchFile(t, root, "internal/devnode/watch.go", "package devnode\n")
	writeWatchFile(t, root, "cmd/dory-dev/main.go", "package main\n")
	writeWatchFile(t, root, "internal/web/node_modules/pkg/index.json", "{}\n")
	writeWatchFile(t, root, "internal/tmp/cache.go", "package tmp\n")
	writeWatchFile(t, root, "web/app.ts", "export {}\n")
	writeWatchFile(t, root, "web/embed_test.go", "package web\n")

	time.Sleep(100 * time.Millisecond)
	cancel()
	<-done

	if got := calls.Load(); got != 0 {
		t.Fatalf("expected 0 callbacks for ignored paths, got %d", got)
	}
}

func TestWatchSourcesCancellationStopsPromptly(t *testing.T) {
	root := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())

	done := make(chan struct{})
	go func() {
		defer close(done)
		watchSources(ctx, root, time.Second, time.Second, func() {})
	}()

	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("watchSources did not return promptly after cancellation")
	}
}
