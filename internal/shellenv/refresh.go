package shellenv

import (
	"context"
	"errors"
	"log"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
)

// Only the macOS core enables probes, before starting its workers. The PATH
// belongs to the process, so provider and GitHub requests share one probe.
var process *refresher

type refresher struct {
	env     env
	mu      sync.Mutex
	running chan struct{}
	last    time.Time
}

// Init completes the initial PATH and enables later refreshes.
func Init(ctx context.Context) {
	process = &refresher{env: system()}
	Refresh(ctx, 0)
}

// Refresh reads the login shell again. Explicit actions use a zero minimum
// age so a change made just after startup is visible immediately.
func Refresh(ctx context.Context, minAge time.Duration) {
	if process != nil {
		process.refresh(ctx, minAge)
	}
}

func (r *refresher) refresh(ctx context.Context, minAge time.Duration) {
	r.mu.Lock()
	if done := r.running; done != nil {
		r.mu.Unlock()
		select {
		case <-done:
		case <-ctx.Done():
		}
		return
	}
	if ctx.Err() != nil || time.Since(r.last) < minAge {
		r.mu.Unlock()
		return
	}
	r.running = make(chan struct{})
	r.mu.Unlock()

	if added, err := extend(ctx, r.env); err != nil {
		log.Printf("dory: PATH of the login shell: %v", err)
	} else if len(added) > 0 {
		log.Printf("dory: PATH completed with %s", strings.Join(added, ":"))
	}

	r.mu.Lock()
	r.last = time.Now()
	close(r.running)
	r.running = nil
	r.mu.Unlock()
}

// CommandContext retries only a failed lookup. exec resolves the executable
// when building the command, so the first command cannot see a new PATH.
func CommandContext(ctx context.Context, minAge time.Duration, name string, args ...string) *exec.Cmd {
	cmd := cmdexec.CommandContext(ctx, name, args...)
	if process != nil && errors.Is(cmd.Err, exec.ErrNotFound) {
		Refresh(ctx, minAge)
		return cmdexec.CommandContext(ctx, name, args...)
	}
	return cmd
}
