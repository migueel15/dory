package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func initTestRepoWithOrigin(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	ctx := context.Background()
	if _, err := Run(ctx, dir, "init"); err != nil {
		t.Fatalf("git init: %v", err)
	}
	if _, err := Run(ctx, dir, "remote", "add", "origin", "https://example.com/repo.git"); err != nil {
		t.Fatalf("git remote add: %v", err)
	}
	return dir
}

func TestSyncOriginSharesConcurrentFetch(t *testing.T) {
	repo := initTestRepoWithOrigin(t)
	orig := syncOriginRunner
	t.Cleanup(func() { syncOriginRunner = orig })

	var calls atomic.Int32
	started := make(chan struct{})
	release := make(chan struct{})
	syncOriginRunner = func(ctx context.Context, dir string, idle time.Duration) error {
		if calls.Add(1) == 1 {
			close(started)
		}
		select {
		case <-release:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}

	var wg sync.WaitGroup
	errs := make([]error, 2)
	for i := range 2 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			errs[idx] = SyncOrigin(context.Background(), repo)
		}(i)
	}
	<-started
	time.Sleep(20 * time.Millisecond)
	close(release)
	wg.Wait()

	if calls.Load() != 1 {
		t.Fatalf("expected 1 shared fetch, got %d", calls.Load())
	}
	for i, err := range errs {
		if err != nil {
			t.Fatalf("caller %d error: %v", i, err)
		}
	}
}

func TestSyncOriginCancelOneKeepsOtherRunning(t *testing.T) {
	repo := initTestRepoWithOrigin(t)
	orig := syncOriginRunner
	t.Cleanup(func() { syncOriginRunner = orig })

	started := make(chan struct{})
	release := make(chan struct{})
	var cancelled atomic.Bool
	syncOriginRunner = func(ctx context.Context, dir string, idle time.Duration) error {
		select {
		case <-started:
		default:
			close(started)
		}
		select {
		case <-release:
			return nil
		case <-ctx.Done():
			cancelled.Store(true)
			return ctx.Err()
		}
	}

	ctx1, cancel1 := context.WithCancel(context.Background())
	err1Ch := make(chan error, 1)
	err2Ch := make(chan error, 1)

	go func() { err1Ch <- SyncOrigin(ctx1, repo) }()
	<-started
	go func() { err2Ch <- SyncOrigin(context.Background(), repo) }()
	time.Sleep(20 * time.Millisecond)

	cancel1()
	if err := <-err1Ch; !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled for caller 1, got %v", err)
	}
	if cancelled.Load() {
		t.Fatalf("shared fetch was cancelled while another consumer was still waiting")
	}
	close(release)
	if err := <-err2Ch; err != nil {
		t.Fatalf("caller 2 should succeed, got %v", err)
	}
}

func TestSyncOriginDifferentReposRunInParallel(t *testing.T) {
	repo1 := initTestRepoWithOrigin(t)
	repo2 := initTestRepoWithOrigin(t)
	orig := syncOriginRunner
	t.Cleanup(func() { syncOriginRunner = orig })

	bothStarted := make(chan struct{})
	var active atomic.Int32
	release := make(chan struct{})
	syncOriginRunner = func(ctx context.Context, dir string, idle time.Duration) error {
		if active.Add(1) == 2 {
			close(bothStarted)
		}
		select {
		case <-release:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}

	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); _ = SyncOrigin(context.Background(), repo1) }()
	go func() { defer wg.Done(); _ = SyncOrigin(context.Background(), repo2) }()

	select {
	case <-bothStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("expected fetches for different repositories to run in parallel")
	}
	close(release)
	wg.Wait()
	_ = os.RemoveAll(filepath.Join(repo1, ".git"))
}
