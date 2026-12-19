package kit

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
)

func renewalPath(t *testing.T) string {
	t.Helper()
	path := t.TempDir()
	t.Cleanup(func() { renewals.Delete(path) })
	return path
}

func TestRenewOnceSharesOneRenewal(t *testing.T) {
	path := renewalPath(t)
	var expired atomic.Bool
	var runs atomic.Int32
	expired.Store(true)
	const callers = 8
	var wg, checked sync.WaitGroup
	checked.Add(callers)
	for range callers {
		wg.Go(func() {
			// Hold the renewal until every caller has seen the expired token.
			seen := sync.OnceFunc(checked.Done)
			RenewOnce(t.Context(), path, func() bool {
				stale := expired.Load()
				seen()
				return stale
			}, func(context.Context) {
				runs.Add(1)
				checked.Wait()
				expired.Store(false)
			})
			if expired.Load() {
				t.Error("a caller went on before the renewal ended")
			}
		})
	}
	wg.Wait()
	if runs.Load() != 1 {
		t.Fatalf("renewals = %d, want 1", runs.Load())
	}
}

func TestRenewOnceDoesNotRepeatAFailure(t *testing.T) {
	path := renewalPath(t)
	runs := 0
	for range 3 {
		RenewOnce(t.Context(), path, func() bool { return true }, func(context.Context) { runs++ })
	}
	if runs != 1 {
		t.Fatalf("renewals = %d, want 1", runs)
	}
}

func TestRenewOnceWaiterCanGiveUp(t *testing.T) {
	path := renewalPath(t)
	started, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	always := func() bool { return true }
	go func() {
		defer close(done)
		RenewOnce(context.Background(), path, always, func(context.Context) { close(started); <-release })
	}()
	<-started
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	RenewOnce(ctx, path, always, func(context.Context) { t.Error("second renewal") })
	close(release)
	<-done
}

func TestAskLetsTheProcessSaveBeforeItEnds(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("needs sh")
	}
	saved := filepath.Join(t.TempDir(), "saved")
	cmd := cmdexec.Command("sh", "-c", `read x; echo answer; cat >/dev/null; sleep 0.1; echo ok > "$0"`, saved)
	if err := Ask(t.Context(), cmd, []string{"ask"}, func([]byte) (bool, error) { return true, nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(saved); err != nil {
		t.Fatal("the process was killed before it saved")
	}
}

func TestAskStopsAProcessThatDoesNotEnd(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("needs sh")
	}
	old := exitGrace
	exitGrace = 50 * time.Millisecond
	defer func() { exitGrace = old }()
	start := time.Now()
	cmd := cmdexec.Command("sh", "-c", `echo answer; exec sleep 20`)
	if err := Ask(t.Context(), cmd, nil, func([]byte) (bool, error) { return true, nil }); err != nil {
		t.Fatal(err)
	}
	if time.Since(start) > 5*time.Second {
		t.Fatal("the process was not stopped")
	}
}
