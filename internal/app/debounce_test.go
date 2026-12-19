package app

import (
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

func TestDebounceFoldsCallsIntoOneRun(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var d debounce
		var runs atomic.Int32
		const delay = 20 * time.Millisecond
		for range 5 {
			d.call(delay, func() { runs.Add(1) })
			time.Sleep(delay / 2)
		}
		synctest.Wait()
		if n := runs.Load(); n != 0 {
			t.Fatalf("ran %d times before quiet period ended", n)
		}
		time.Sleep(4 * delay)
		synctest.Wait()
		if n := runs.Load(); n != 1 {
			t.Fatalf("runs = %d, want 1", n)
		}
	})
}
