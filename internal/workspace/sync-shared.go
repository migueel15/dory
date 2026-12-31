package workspace

import (
	"context"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type syncKey struct {
	commonDir string
	originURL string
	idle      time.Duration
}

type sharedSync struct {
	waiters int
	cancel  context.CancelFunc
	done    chan struct{}
	err     error
}

var (
	sharedSyncMu sync.Mutex
	sharedSyncs  = map[syncKey]*sharedSync{}
	// syncOriginRunner executes one git fetch; tests may override it.
	syncOriginRunner = runSyncOriginWithIdle
)

func sharedSyncKey(ctx context.Context, dir string, idle time.Duration) (syncKey, bool) {
	common, err := Output(ctx, dir, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil || strings.TrimSpace(common) == "" {
		return syncKey{}, false
	}
	if resolved, err := filepath.EvalSymlinks(common); err == nil && resolved != "" {
		common = resolved
	}
	common = filepath.Clean(common)

	originURL, err := Output(ctx, dir, "remote", "get-url", "origin")
	if err != nil || strings.TrimSpace(originURL) == "" {
		return syncKey{}, false
	}
	return syncKey{
		commonDir: common,
		originURL: strings.TrimSpace(originURL),
		idle:      idle,
	}, true
}

func syncOriginWithIdle(ctx context.Context, dir string, idle time.Duration) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	key, ok := sharedSyncKey(ctx, dir, idle)
	if !ok {
		return syncOriginRunner(ctx, dir, idle)
	}

	sharedSyncMu.Lock()
	call := sharedSyncs[key]
	if call == nil {
		callCtx, cancel := context.WithCancel(context.Background())
		call = &sharedSync{
			waiters: 1,
			cancel:  cancel,
			done:    make(chan struct{}),
		}
		sharedSyncs[key] = call
		runner := syncOriginRunner
		go func() {
			err := runner(callCtx, dir, idle)
			sharedSyncMu.Lock()
			if sharedSyncs[key] == call {
				delete(sharedSyncs, key)
			}
			sharedSyncMu.Unlock()
			call.err = err
			close(call.done)
			cancel()
		}()
	} else {
		call.waiters++
	}
	sharedSyncMu.Unlock()

	select {
	case <-call.done:
		return call.err
	case <-ctx.Done():
		sharedSyncMu.Lock()
		call.waiters--
		shouldCancel := call.waiters == 0
		if shouldCancel && sharedSyncs[key] == call {
			delete(sharedSyncs, key)
		}
		sharedSyncMu.Unlock()
		if shouldCancel {
			call.cancel()
		}
		return ctx.Err()
	}
}
