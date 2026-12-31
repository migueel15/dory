package browser

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"slices"
	"sort"
	"strings"
	"testing"
	"time"
)

func recordPageURL() string {
	html := `<!doctype html><title>Grabación</title>
<style>body{margin:0;background:#111}#a{width:80px;height:80px;background:#6d5dfc;border-radius:50%}</style>
<div id="a"></div>
<script>let t=0;function f(){t+=0.05;const a=document.getElementById("a");a.style.transform="translate("+(200+150*Math.sin(t))+"px,"+(150+100*Math.cos(t))+"px)";requestAnimationFrame(f)}f()</script>`
	return "data:text/html;base64," + base64.StdEncoding.EncodeToString([]byte(html))
}

func openRecordPage(t *testing.T, m *Manager, ctx context.Context, thread string) string {
	t.Helper()
	tab, err := m.OpenWithOptions(ctx, thread, OpenOptions{
		URL: recordPageURL(), Target: TargetInternal, Width: 640, Height: 480,
	})
	if err != nil {
		t.Fatal(err)
	}
	return tab.ID
}

func chromiumTargetIDs(t *testing.T, m *Manager) []string {
	t.Helper()
	m.mu.Lock()
	ch := m.chrome
	m.mu.Unlock()
	if ch == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeoutShort)
	defer cancel()
	raw, err := ch.conn.call(ctx, "", "Target.getTargets", nil)
	if err != nil {
		t.Fatal(err)
	}
	var r struct {
		TargetInfos []struct {
			TargetID string `json:"targetId"`
			Type     string `json:"type"`
		} `json:"targetInfos"`
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		t.Fatal(err)
	}
	ids := make([]string, 0, len(r.TargetInfos))
	for _, info := range r.TargetInfos {
		// Chromium starts its own workers and UI targets at any moment.
		if info.Type == "page" {
			ids = append(ids, info.TargetID)
		}
	}
	sort.Strings(ids)
	return ids
}

func waitSameTargets(t *testing.T, m *Manager, want []string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		got := chromiumTargetIDs(t, m)
		if slices.Equal(got, want) {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("Chromium targets changed:\n got %v\nwant %v", got, want)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestRecordAnimation(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	tab := openRecordPage(t, m, ctx, "th")
	before := chromiumTargetIDs(t, m)
	if err := m.RecordStart(ctx, "th", RecordOptions{TabID: tab, Target: TargetInternal}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(2 * time.Second)
	res, err := m.RecordStop(ctx, "th", tab, TargetInternal)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(res.Video, []byte{0x1a, 0x45, 0xdf, 0xa3}) {
		t.Fatalf("video does not start with the EBML header: %x", res.Video[:min(len(res.Video), 8)])
	}
	if res.Frames <= 20 {
		t.Fatalf("frames drawn = %d, want more than 20", res.Frames)
	}
	if res.Bytes != len(res.Video) || res.Bytes == 0 {
		t.Fatalf("bytes = %d, video = %d", res.Bytes, len(res.Video))
	}
	if res.Truncated {
		t.Fatal("a manual stop must not be truncated")
	}
	waitSameTargets(t, m, before)
}

func TestRecordTwoThreads(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	tab1 := openRecordPage(t, m, ctx, "th1")
	tab2 := openRecordPage(t, m, ctx, "th2")
	before := chromiumTargetIDs(t, m)
	if err := m.RecordStart(ctx, "th1", RecordOptions{TabID: tab1, Target: TargetInternal}); err != nil {
		t.Fatal(err)
	}
	if err := m.RecordStart(ctx, "th2", RecordOptions{TabID: tab2, Target: TargetInternal}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(1200 * time.Millisecond)
	res1, err := m.RecordStop(ctx, "th1", tab1, TargetInternal)
	if err != nil {
		t.Fatal(err)
	}
	res2, err := m.RecordStop(ctx, "th2", tab2, TargetInternal)
	if err != nil {
		t.Fatal(err)
	}
	for i, res := range []RecordResult{res1, res2} {
		if !bytes.HasPrefix(res.Video, []byte{0x1a, 0x45, 0xdf, 0xa3}) || len(res.Video) == 0 {
			t.Fatalf("recording %d is not a WebM", i)
		}
	}
	waitSameTargets(t, m, before)
}

func TestRecordRejectsSharedTab(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	tab, err := m.Open(ctx, "th", recordPageURL(), false)
	if err != nil {
		t.Fatal(err)
	}
	before := chromiumTargetIDs(t, m)
	err = m.RecordStart(ctx, "th", RecordOptions{TabID: tab.ID, Target: TargetAuto})
	if err == nil || !strings.Contains(err.Error(), "solo funciona en páginas internas") {
		t.Fatalf("shared tab recording error = %v", err)
	}
	waitSameTargets(t, m, before)
}

func TestRecordRejectsSecondRecording(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	tab := openRecordPage(t, m, ctx, "th")
	before := chromiumTargetIDs(t, m)
	if err := m.RecordStart(ctx, "th", RecordOptions{TabID: tab, Target: TargetInternal}); err != nil {
		t.Fatal(err)
	}
	if err := m.RecordStart(ctx, "th", RecordOptions{TabID: tab, Target: TargetInternal}); err == nil {
		t.Fatal("a second recording on the same page must fail")
	}
	// Stop immediately: the rejected start must leave a usable first video.
	res, err := m.RecordStop(ctx, "th", tab, TargetInternal)
	if err != nil {
		t.Fatal(err)
	}
	if res.Frames < 1 || !bytes.HasPrefix(res.Video, []byte{0x1a, 0x45, 0xdf, 0xa3}) {
		t.Fatalf("immediate stop: frames=%d bytes=%d, want a WebM with a frame", res.Frames, len(res.Video))
	}
	waitSameTargets(t, m, before)
}

func waitRecordFinished(t *testing.T, m *Manager, tab string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		m.mu.Lock()
		p := m.internal[tab]
		done := p != nil && p.rec != nil && !p.recording
		m.mu.Unlock()
		if done {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("recording did not stop on its own within 5 seconds")
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func TestRecordTruncatesByTime(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	tab := openRecordPage(t, m, ctx, "th")
	before := chromiumTargetIDs(t, m)
	if err := m.RecordStart(ctx, "th", RecordOptions{TabID: tab, Target: TargetInternal, MaxSeconds: 1}); err != nil {
		t.Fatal(err)
	}
	waitRecordFinished(t, m, tab)
	m.mu.Lock()
	p := m.internal[tab]
	m.mu.Unlock()
	if p == nil || p.rec == nil || p.recording {
		t.Fatal("after the cut the page must keep the uncollected recording with recording false")
	}
	m.drawCursor(ctx, p, 50, 50)
	var kind string
	if err := evaluate(ctx, p.target, "typeof window.__doryCursor", &kind); err != nil || kind != "number" {
		t.Fatalf("cursor timeout after the cut = %q, %v", kind, err)
	}
	w, h := 800, 600
	if _, err := m.ResizeWithTarget(ctx, "th", tab, ResizeOptions{Target: TargetInternal, Width: &w, Height: &h}); err != nil {
		t.Fatalf("resize after the cut: %v", err)
	}
	newErr := m.RecordStart(ctx, "th", RecordOptions{TabID: tab, Target: TargetInternal})
	if newErr == nil || !strings.Contains(newErr.Error(), "sin recoger") || !strings.Contains(newErr.Error(), "browser_record_stop") {
		t.Fatalf("start with an uncollected recording = %v", newErr)
	}
	res, err := m.RecordStop(ctx, "th", tab, TargetInternal)
	if err != nil {
		t.Fatal(err)
	}
	if !res.Truncated {
		t.Fatal("a recording cut by max_seconds must be truncated")
	}
	if !bytes.HasPrefix(res.Video, []byte{0x1a, 0x45, 0xdf, 0xa3}) || len(res.Video) == 0 {
		t.Fatal("truncated recording is not a WebM")
	}
	if err := m.RecordStart(ctx, "th", RecordOptions{TabID: tab, Target: TargetInternal}); err != nil {
		t.Fatalf("start after collecting a truncated recording: %v", err)
	}
	time.Sleep(300 * time.Millisecond)
	if _, err := m.RecordStop(ctx, "th", tab, TargetInternal); err != nil {
		t.Fatal(err)
	}
	waitSameTargets(t, m, before)
}

func TestRecordResizeAndNavigation(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	tab := openRecordPage(t, m, ctx, "th")
	before := chromiumTargetIDs(t, m)
	if err := m.RecordStart(ctx, "th", RecordOptions{TabID: tab, Target: TargetInternal}); err != nil {
		t.Fatal(err)
	}
	w, h := 800, 600
	if _, err := m.ResizeWithTarget(ctx, "th", tab, ResizeOptions{Target: TargetInternal, Width: &w, Height: &h}); err == nil || !strings.Contains(err.Error(), "mientras se graba") {
		t.Fatalf("resize with size while recording = %v", err)
	}
	resizeTheme, err := m.ResizeWithTarget(ctx, "th", tab, ResizeOptions{Target: TargetInternal, Theme: "dark"})
	if err != nil || resizeTheme.Theme != "dark" {
		t.Fatalf("theme while recording = %+v, %v", resizeTheme, err)
	}
	other := "data:text/html;base64," + base64.StdEncoding.EncodeToString([]byte(`<title>Otra</title><div id="next">Siguiente</div>`))
	if _, err := m.NavigateWithTarget(ctx, "th", tab, TargetInternal, other); err != nil {
		t.Fatalf("navigate while recording: %v", err)
	}
	m.mu.Lock()
	p := m.internal[tab]
	still := p != nil && p.recording && p.rec != nil
	m.mu.Unlock()
	if !still {
		t.Fatal("navigation stopped the recording")
	}
	var title string
	if err := evaluate(ctx, p.target, "document.getElementById('next').textContent", &title); err != nil || title != "Siguiente" {
		t.Fatalf("new page after navigation = %q, %v", title, err)
	}
	time.Sleep(400 * time.Millisecond)
	res, err := m.RecordStop(ctx, "th", tab, TargetInternal)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(res.Video, []byte{0x1a, 0x45, 0xdf, 0xa3}) || len(res.Video) == 0 || res.Truncated {
		t.Fatalf("recording across navigation: bytes=%d truncated=%v", len(res.Video), res.Truncated)
	}
	waitSameTargets(t, m, before)
}

func TestRecordCloseTabReleasesAux(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	keep := openRecordPage(t, m, ctx, "keep")
	_ = keep
	before := chromiumTargetIDs(t, m)
	tab := openRecordPage(t, m, ctx, "th")
	if err := m.RecordStart(ctx, "th", RecordOptions{TabID: tab, Target: TargetInternal}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(200 * time.Millisecond)
	if err := m.Close(ctx, "th", tab); err != nil {
		t.Fatal(err)
	}
	waitSameTargets(t, m, before)
}
