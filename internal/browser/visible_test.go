package browser

import (
	"context"
	"strings"
	"testing"
	"time"
)

// checkMouse fails when the page does not paint, since Chromium then never
// acknowledges mouse events.
func checkMouse(t *testing.T, m *Manager, thread, tab string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if _, err := m.MoveWithTarget(ctx, thread, tab, TargetInternal, []MoveStep{{X: 200, Y: 150, Click: true}, {X: 40, Y: 40}}); err != nil {
		t.Fatalf("mouse in tab %s: %v", tab, err)
	}
}

func TestMouseWithAnotherTabInFront(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	first := openRecordPage(t, m, ctx, "t1")
	second := openRecordPage(t, m, ctx, "t2")
	checkMouse(t, m, "t2", second)
	checkMouse(t, m, "t1", first)
}

func TestInputTimesOutOnBusyPage(t *testing.T) {
	previous := inputTimeout
	inputTimeout = 500 * time.Millisecond
	defer func() { inputTimeout = previous }()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	tab := openInternalTestPage(t, m, ctx, "busy", `<!doctype html><body style="height:100vh"><script>
addEventListener("mousedown", () => { const end = Date.now() + 3000; while (Date.now() < end); });
</script>`)
	_, err := m.MoveWithTarget(ctx, "busy", tab.ID, TargetInternal, []MoveStep{{X: 100, Y: 100, Click: true}})
	if err == nil || !strings.Contains(err.Error(), "no respondió") {
		t.Fatalf("err = %v, want the input timeout", err)
	}
}
