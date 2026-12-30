package browser

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image/png"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/localdb"
)

// stubTarget records the CDP calls a page receives, so the tests can check
// the viewport a capture uses without running Chromium.
type stubTarget struct {
	mu     sync.Mutex
	calls  []stubCall
	closed bool
}

type stubCall struct {
	method string
	params map[string]any
}

var stubPNG = base64.StdEncoding.EncodeToString([]byte("\x89PNG\r\n\x1a\nrest"))

func (s *stubTarget) Call(_ context.Context, method string, params any) (json.RawMessage, error) {
	raw, _ := json.Marshal(params)
	var decoded map[string]any
	json.Unmarshal(raw, &decoded)
	s.mu.Lock()
	s.calls = append(s.calls, stubCall{method: method, params: decoded})
	s.mu.Unlock()
	switch method {
	case "Page.captureScreenshot":
		return json.RawMessage(`{"data":"` + stubPNG + `"}`), nil
	case "Page.getLayoutMetrics":
		return json.RawMessage(`{"cssContentSize":{"width":800,"height":600}}`), nil
	case "Runtime.evaluate":
		return json.RawMessage(`{"result":{"value":null}}`), nil
	}
	return json.RawMessage(`{}`), nil
}

func (s *stubTarget) Close() {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
}

func (s *stubTarget) isClosed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closed
}

// viewport returns the width and height of the last viewport override, if any.
func (s *stubTarget) viewport() (int, int, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := len(s.calls) - 1; i >= 0; i-- {
		if s.calls[i].method != "Emulation.setDeviceMetricsOverride" {
			continue
		}
		w, _ := s.calls[i].params["width"].(float64)
		h, _ := s.calls[i].params["height"].(float64)
		return int(w), int(h), true
	}
	return 0, 0, false
}

func (s *stubTarget) callsTo(method string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, c := range s.calls {
		if c.method == method {
			n++
		}
	}
	return n
}

// emulatedFeatures returns the features of the last Emulation.setEmulatedMedia.
func (s *stubTarget) emulatedFeatures() ([]any, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := len(s.calls) - 1; i >= 0; i-- {
		if s.calls[i].method != "Emulation.setEmulatedMedia" {
			continue
		}
		features, _ := s.calls[i].params["features"].([]any)
		return features, true
	}
	return nil, false
}

func newTestManager(t *testing.T) (*Manager, context.Context) {
	t.Helper()
	ctx := context.Background()
	db, err := localdb.Open(ctx, filepath.Join(t.TempDir(), "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return &Manager{DB: db}, ctx
}

func seedInternal(m *Manager, tab, thread string, target Target, width, height int) *page {
	p := &page{tab: tab, thread: thread, backend: "node", internal: true, url: "https://ejemplo.test", title: "Ejemplo",
		width: width, height: height, used: time.Now(), viewers: map[*Client]struct{}{}, target: target}
	m.mu.Lock()
	m.init()
	m.internal[tab] = p
	m.mu.Unlock()
	return p
}

func seedDesktopView(m *Manager, tab, thread string, c *Client) *page {
	dt := &desktopTarget{c: c, tab: tab, ready: make(chan struct{}), closed: make(chan struct{}), pending: map[int64]chan clientMessage{}}
	p := &page{tab: tab, thread: thread, backend: "desktop", target: dt, used: time.Now(), viewers: map[*Client]struct{}{}}
	m.mu.Lock()
	m.init()
	m.live[tab] = p
	m.threadLocked(thread).clients[c] = struct{}{}
	m.mu.Unlock()
	return p
}

func boolPtr(v bool) *bool { return &v }

func intPtr(v int) *int { return &v }

func TestNormalizeTarget(t *testing.T) {
	cases := map[string]string{
		"":         TargetAuto,
		"auto":     TargetAuto,
		"desktop":  TargetNative,
		"native":   TargetNative,
		"headless": TargetInternal,
		"node":     TargetInternal,
		"internal": TargetInternal,
		" NATIVE ": TargetNative,
	}
	for in, want := range cases {
		got, err := normalizeTarget(in)
		if err != nil || got != want {
			t.Fatalf("normalizeTarget(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	if _, err := normalizeTarget("window"); err == nil {
		t.Fatal("an unknown target must fail")
	}
	m := &Manager{}
	if _, err := m.OpenWithOptions(context.Background(), "th", OpenOptions{URL: "example.com", Target: "window"}); err == nil {
		t.Fatal("OpenWithOptions must reject an unknown target before touching any engine")
	}
}

func TestVisibilityCountsOnlyRealViews(t *testing.T) {
	m := &Manager{}
	c := &Client{m: m, thread: "th", desktop: true}
	seedDesktopView(m, "t1", "th", c)

	c.muVisibleTest(m, "t1", 0, 0)
	if _, ok := m.visibleDesktopTab("th"); ok {
		t.Fatal("a zero-size view must not count as visible")
	}
	if m.hasVisibleDesktop("th") {
		t.Fatal("a parked view must not count as a visible desktop")
	}

	c.muVisibleTest(m, "t1", 900, 700)
	if id, ok := m.visibleDesktopTab("th"); !ok || id != "t1" {
		t.Fatalf("visible tab = %q, %v; want t1", id, ok)
	}

	m.handle(c, clientMessage{T: "visibility", Tab: "t1", Visible: boolPtr(true), Width: 900, Height: 700})
	if id, ok := m.visibleDesktopTab("th"); !ok || id != "t1" {
		t.Fatalf("visibility message: tab = %q, %v", id, ok)
	}

	m.handle(c, clientMessage{T: "visibility", Tab: "t1", Visible: boolPtr(true), Width: 0, Height: 700})
	if _, ok := m.visibleDesktopTab("th"); ok {
		t.Fatal("a zero-size visibility message must hide the view")
	}

	c.muVisibleTest(m, "t1", 900, 700)
	m.handle(c, clientMessage{T: "hide"})
	if _, ok := m.visibleDesktopTab("th"); ok {
		t.Fatal("a hidden view must not count as visible")
	}

	// A parked view makes awaitDesktop return at once instead of waiting.
	c.muVisibleTest(m, "t1", 0, 0)
	start := time.Now()
	if p := m.awaitDesktop(context.Background(), "th", Tab{ID: "t1", Active: true}); p != nil {
		t.Fatal("awaitDesktop must not use a parked view")
	}
	if time.Since(start) > time.Second {
		t.Fatal("awaitDesktop waited for a parked view")
	}
}

// muVisibleTest is the test helper that marks a client's view, as the view
// message does.
func (c *Client) muVisibleTest(m *Manager, tab string, width, height int) {
	m.markVisible(c, tab, width, height)
}

func TestInternalPagesAreIsolated(t *testing.T) {
	m, ctx := newTestManager(t)
	var notified []string
	m.Changed = func(threadID string) { notified = append(notified, threadID) }

	userTab, err := m.insert(ctx, "th", "https://usuario.test")
	if err != nil {
		t.Fatal(err)
	}
	stub := &stubTarget{}
	p := seedInternal(m, "int_1", "th", stub, 1920, 1080)

	tabs, err := m.Tabs(ctx, "th")
	if err != nil {
		t.Fatal(err)
	}
	if len(tabs) != 1 || tabs[0].ID != userTab.ID {
		t.Fatalf("internal page leaked into the user's tabs: %+v", tabs)
	}
	if !tabs[0].Active {
		t.Fatal("the user's active tab changed")
	}

	st, err := m.State(ctx, "th")
	if err != nil {
		t.Fatal(err)
	}
	if len(st.InternalTabs) != 1 || st.InternalTabs[0].ID != "int_1" || !st.InternalTabs[0].Internal {
		t.Fatalf("internal tabs = %+v", st.InternalTabs)
	}
	if len(st.Tabs) != 1 {
		t.Fatalf("state tabs = %+v", st.Tabs)
	}
	if !m.IsInternalTab("th", "int_1") || m.IsInternalTab("otro", "int_1") {
		t.Fatal("IsInternalTab must follow the owner thread")
	}

	// Adopting an internal page must not notify the panel; adopting a user
	// page must.
	m.mu.Lock()
	delete(m.internal, p.tab)
	m.mu.Unlock()
	m.adoptLive(p)
	if len(notified) != 0 {
		t.Fatalf("internal page notified the panel: %v", notified)
	}
	m.adoptLive(&page{tab: userTab.ID, thread: "th", backend: "node", target: &stubTarget{},
		used: time.Now(), viewers: map[*Client]struct{}{}})
	if len(notified) != 1 || notified[0] != "th" {
		t.Fatalf("user page did not notify the panel: %v", notified)
	}
}

func TestCloseAndForgetInternalPages(t *testing.T) {
	m, ctx := newTestManager(t)
	var notified int
	m.Changed = func(string) { notified++ }

	userTab, err := m.insert(ctx, "th", "https://usuario.test")
	if err != nil {
		t.Fatal(err)
	}
	stub := &stubTarget{}
	seedInternal(m, "int_1", "th", stub, 1920, 1080)

	if err := m.Close(ctx, "th", "int_1"); err != nil {
		t.Fatal(err)
	}
	if !stub.isClosed() {
		t.Fatal("closing an internal page must close its target")
	}
	if m.IsInternalTab("th", "int_1") {
		t.Fatal("the internal page is still registered")
	}
	tabs, err := m.Tabs(ctx, "th")
	if err != nil {
		t.Fatal(err)
	}
	if len(tabs) != 1 || tabs[0].ID != userTab.ID || !tabs[0].Active {
		t.Fatalf("closing an internal page touched the user's tabs: %+v", tabs)
	}
	if notified != 0 {
		t.Fatalf("closing an internal page notified the panel %d times", notified)
	}

	other := &stubTarget{}
	seedInternal(m, "int_2", "th", other, 1920, 1080)
	m.mu.Lock()
	delete(m.live, userTab.ID)
	m.mu.Unlock()
	if err := m.Close(ctx, "th", userTab.ID); err != nil {
		t.Fatal(err)
	}
	if notified != 1 {
		t.Fatalf("closing a user tab notified %d times, want 1", notified)
	}

	last := &stubTarget{}
	seedInternal(m, "int_3", "th", last, 1920, 1080)
	m.Forget(ctx, "th")
	if !last.isClosed() {
		t.Fatal("Forget must close the thread's internal pages")
	}
	if m.IsInternalTab("th", "int_3") {
		t.Fatal("Forget left an internal page registered")
	}
}

func TestTargetResolution(t *testing.T) {
	m, ctx := newTestManager(t)
	stub := &stubTarget{}
	seedInternal(m, "int_1", "th", stub, 1920, 1080)

	// Internal pages resolve even while the user has control.
	m.SetUserControl("th", true)
	p, err := m.resolvePage(ctx, "th", "int_1", TargetInternal, true)
	if err != nil || p.tab != "int_1" {
		t.Fatalf("internal resolution = %+v, %v", p, err)
	}
	p, err = m.resolvePage(ctx, "th", "int_1", TargetAuto, true)
	if err != nil || p.tab != "int_1" {
		t.Fatalf("auto resolution of an internal page = %+v, %v", p, err)
	}

	if _, err := m.resolvePage(ctx, "th", "", TargetNative, true); err != errNoNativeView {
		t.Fatalf("native without a visible view = %v, want errNoNativeView", err)
	}
	if _, err := m.OpenWithOptions(ctx, "th", OpenOptions{URL: "https://ejemplo.test", Target: TargetNative}); err != errNoNativeView {
		t.Fatalf("OpenWithOptions native without a view = %v, want errNoNativeView", err)
	}

	c := &Client{m: m, thread: "th", desktop: true}
	seedDesktopView(m, "t1", "th", c)
	c.visible = false
	c.visibleTab = "t1"
	if _, err := m.resolvePage(ctx, "th", "t1", TargetNative, true); err != errNoNativeView {
		t.Fatalf("parked native view = %v, want errNoNativeView", err)
	}
	c.visible = true
	p, err = m.resolvePage(ctx, "th", "t1", TargetNative, true)
	if err != nil || p.tab != "t1" {
		t.Fatalf("visible native resolution = %+v, %v", p, err)
	}

	if _, err := m.resolvePage(ctx, "th", "int_1", "window", true); err == nil {
		t.Fatal("an unknown target must fail")
	}
}

func TestScreenshotDimensions(t *testing.T) {
	m := &Manager{}
	stub := &stubTarget{}
	seedInternal(m, "int_1", "th", stub, 1920, 1080)

	png, err := m.ScreenshotWithOptions(context.Background(), "th", ScreenshotOptions{TabID: "int_1", Target: TargetInternal})
	if err != nil || !bytes.HasPrefix(png, []byte("\x89PNG")) {
		t.Fatalf("screenshot = %v, %v", len(png), err)
	}
	if w, h, ok := stub.viewport(); !ok || w != 1920 || h != 1080 {
		t.Fatalf("default internal viewport = %d×%d (%v), want 1920×1080", w, h, ok)
	}

	if _, err := m.ScreenshotWithOptions(context.Background(), "th", ScreenshotOptions{
		TabID: "int_1", Target: TargetInternal, Width: 2560, Height: 1440,
	}); err != nil {
		t.Fatal(err)
	}
	if w, h, ok := stub.viewport(); !ok || w != 2560 || h != 1440 {
		t.Fatalf("requested internal viewport = %d×%d (%v), want 2560×1440", w, h, ok)
	}

	// A page without stored dimensions still gets the internal default.
	zero := &stubTarget{}
	seedInternal(m, "int_2", "th", zero, 0, 0)
	if _, err := m.ScreenshotWithOptions(context.Background(), "th", ScreenshotOptions{TabID: "int_2", Target: "headless"}); err != nil {
		t.Fatal(err)
	}
	if w, h, ok := zero.viewport(); !ok || w != 1920 || h != 1080 {
		t.Fatalf("default viewport of a sizeless page = %d×%d (%v)", w, h, ok)
	}
}

func TestScreenshotLeavesSharedPagesSize(t *testing.T) {
	m, ctx := newTestManager(t)
	userTab, err := m.insert(ctx, "th", "https://usuario.test")
	if err != nil {
		t.Fatal(err)
	}
	stub := &stubTarget{}
	m.mu.Lock()
	m.init()
	m.live[userTab.ID] = &page{tab: userTab.ID, thread: "th", backend: "node", target: stub,
		url: "https://usuario.test", used: time.Now(), viewers: map[*Client]struct{}{}}
	m.mu.Unlock()

	if _, err := m.ScreenshotWithOptions(ctx, "th", ScreenshotOptions{TabID: userTab.ID, Target: TargetAuto}); err != nil {
		t.Fatal(err)
	}
	if n := stub.callsTo("Emulation.setDeviceMetricsOverride"); n != 0 {
		t.Fatalf("a shared page was resized %d times", n)
	}
	if n := stub.callsTo("Page.captureScreenshot"); n != 1 {
		t.Fatalf("captures = %d, want 1", n)
	}
}

func TestHeadlessInternalScreenshotRealPNG(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 30*time.Second)

	tab, err := m.OpenWithOptions(ctx, "th", OpenOptions{
		URL:    "data:text/html,<h1>Hybrid</h1>",
		Hidden: true,
		Target: TargetInternal,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !tab.Internal {
		t.Fatalf("expected internal tab, got %+v", tab)
	}
	tabs, err := m.Tabs(ctx, "th")
	if err != nil || len(tabs) != 0 {
		t.Fatalf("user tabs must stay empty, got %+v, %v", tabs, err)
	}

	raw1080, err := m.ScreenshotWithOptions(ctx, "th", ScreenshotOptions{TabID: tab.ID, Target: TargetInternal})
	if err != nil {
		t.Fatal(err)
	}
	cfg1080, err := png.DecodeConfig(bytes.NewReader(raw1080))
	if err != nil {
		t.Fatal(err)
	}
	if cfg1080.Width != 1920 || cfg1080.Height != 1080 {
		t.Fatalf("1080p PNG dimensions = %dx%d, want 1920x1080", cfg1080.Width, cfg1080.Height)
	}

	raw2K, err := m.ScreenshotWithOptions(ctx, "th", ScreenshotOptions{
		TabID:  tab.ID,
		Target: TargetInternal,
		Width:  2560,
		Height: 1440,
	})
	if err != nil {
		t.Fatal(err)
	}
	cfg2K, err := png.DecodeConfig(bytes.NewReader(raw2K))
	if err != nil {
		t.Fatal(err)
	}
	if cfg2K.Width != 2560 || cfg2K.Height != 1440 {
		t.Fatalf("2K PNG dimensions = %dx%d, want 2560x1440", cfg2K.Width, cfg2K.Height)
	}

	if err := m.Close(ctx, "th", tab.ID); err != nil {
		t.Fatal(err)
	}
	if m.IsInternalTab("th", tab.ID) {
		t.Fatal("internal tab must be released after Close")
	}
}

func TestRevealNativeCreatesFirstTabBeforeRequestingView(t *testing.T) {
	m, ctx := newTestManager(t)
	var shown *page
	p, err := m.revealNative(ctx, "th", OpenOptions{Reveal: func() {
		tab, err := m.tab(ctx, "th", "")
		if err != nil || tab.URL != "about:blank" {
			t.Fatalf("expected a blank active tab before reveal, got %+v, %v", tab, err)
		}
		shown = seedDesktopView(m, tab.ID, "th", &Client{m: m, thread: "th", desktop: true, visible: true, visibleTab: tab.ID})
	}})
	if err != nil || p == nil || p != shown {
		t.Fatalf("expected the revealed desktop page, got %p, %v", p, err)
	}
}

func TestPanelWidthMessage(t *testing.T) {
	m, ctx := newTestManager(t)
	var notifications []string
	m.Changed = func(threadID string) { notifications = append(notifications, threadID) }
	c := &Client{m: m, thread: "th"}

	viewWidth := func() int {
		t.Helper()
		st, err := m.State(ctx, "th")
		if err != nil {
			t.Fatal(err)
		}
		return st.ViewWidth
	}

	m.handle(c, clientMessage{T: "width", Width: 412})
	if got := viewWidth(); got != 412 {
		t.Fatalf("view_width = %d, want 412", got)
	}
	if len(notifications) != 1 || notifications[0] != "th" {
		t.Fatalf("notifications = %v, want one for th", notifications)
	}

	// Repeating the same width does not notify again.
	m.handle(c, clientMessage{T: "width", Width: 412})
	if len(notifications) != 1 {
		t.Fatalf("unchanged width notified: %v", notifications)
	}

	for _, width := range []int{-1, 1, 199, 4001} {
		m.handle(c, clientMessage{T: "width", Width: width})
		if got := viewWidth(); got != 412 {
			t.Fatalf("invalid width %d changed view_width to %d", width, got)
		}
		if len(notifications) != 1 {
			t.Fatalf("invalid width %d notified: %v", width, notifications)
		}
	}

	for _, width := range []int{200, 4000, 0} {
		before := len(notifications)
		m.handle(c, clientMessage{T: "width", Width: width})
		if got := viewWidth(); got != width {
			t.Fatalf("view_width = %d, want %d", got, width)
		}
		if len(notifications) != before+1 {
			t.Fatalf("width %d did not notify: %v", width, notifications)
		}
	}
}

func TestResizeWithTarget(t *testing.T) {
	t.Run("internal page resizes the viewport", func(t *testing.T) {
		m, ctx := newTestManager(t)
		stub := &stubTarget{}
		p := seedInternal(m, "int_1", "th", stub, 1920, 1080)

		res, err := m.ResizeWithTarget(ctx, "th", "int_1", ResizeOptions{Target: TargetInternal, Width: intPtr(412), Height: intPtr(800)})
		if err != nil || res.Applied != "page" {
			t.Fatalf("resize internal = %q, %v; want page", res.Applied, err)
		}
		if w, h, ok := stub.viewport(); !ok || w != 412 || h != 800 {
			t.Fatalf("internal viewport = %d×%d (%v), want 412×800", w, h, ok)
		}
		if p.width != 412 || p.height != 800 {
			t.Fatalf("internal stored size = %d×%d, want 412×800", p.width, p.height)
		}
		if _, err := m.ResizeWithTarget(ctx, "th", "int_1", ResizeOptions{Target: TargetInternal, Width: intPtr(0), Height: intPtr(800)}); err == nil || !strings.Contains(err.Error(), "interna") {
			t.Fatalf("width 0 on internal page = %v, want a clear error", err)
		}
		// A missing dimension keeps the current value of the internal page.
		if _, err := m.ResizeWithTarget(ctx, "th", "int_1", ResizeOptions{Target: TargetInternal, Width: intPtr(640)}); err != nil {
			t.Fatal(err)
		}
		if w, h, ok := stub.viewport(); !ok || w != 640 || h != 800 {
			t.Fatalf("internal partial width = %d×%d (%v), want 640×800", w, h, ok)
		}
		if _, err := m.ResizeWithTarget(ctx, "th", "int_1", ResizeOptions{Target: TargetInternal, Height: intPtr(480)}); err != nil {
			t.Fatal(err)
		}
		if w, h, ok := stub.viewport(); !ok || w != 640 || h != 480 {
			t.Fatalf("internal partial height = %d×%d (%v), want 640×480", w, h, ok)
		}
	})

	t.Run("shared with viewers sets panel width", func(t *testing.T) {
		m, ctx := newTestManager(t)
		tab, err := m.insert(ctx, "th", "https://usuario.test")
		if err != nil {
			t.Fatal(err)
		}
		stub := &stubTarget{}
		m.mu.Lock()
		m.init()
		m.live[tab.ID] = &page{tab: tab.ID, thread: "th", backend: "node", target: stub,
			url: tab.URL, used: time.Now(), viewers: map[*Client]struct{}{&Client{}: {}}}
		m.mu.Unlock()

		res, err := m.ResizeWithTarget(ctx, "th", tab.ID, ResizeOptions{Target: TargetAuto, Width: intPtr(412), Height: intPtr(999)})
		if err != nil || res.Applied != "panel" {
			t.Fatalf("resize shared with viewers = %q, %v; want panel", res.Applied, err)
		}
		if n := stub.callsTo("Emulation.setDeviceMetricsOverride"); n != 0 {
			t.Fatalf("shared page with viewers was resized %d times", n)
		}
		st, err := m.State(ctx, "th")
		if err != nil {
			t.Fatal(err)
		}
		if st.ViewWidth != 412 {
			t.Fatalf("view_width = %d, want 412", st.ViewWidth)
		}
		if _, err := m.ResizeWithTarget(ctx, "th", tab.ID, ResizeOptions{Target: TargetAuto, Width: intPtr(199), Height: intPtr(800)}); err == nil {
			t.Fatal("width out of range must fail")
		}
		res, err = m.ResizeWithTarget(ctx, "th", tab.ID, ResizeOptions{Target: TargetAuto, Width: intPtr(0)})
		if err != nil || res.Applied != "panel" {
			t.Fatalf("fill panel = %q, %v; want panel", res.Applied, err)
		}
		if st, err = m.State(ctx, "th"); err != nil || st.ViewWidth != 0 {
			t.Fatalf("view_width after fill = %d, %v; want 0", st.ViewWidth, err)
		}
	})

	t.Run("shared without viewers resizes the page", func(t *testing.T) {
		m, ctx := newTestManager(t)
		tab, err := m.insert(ctx, "th", "https://usuario.test")
		if err != nil {
			t.Fatal(err)
		}
		stub := &stubTarget{}
		m.mu.Lock()
		m.init()
		m.live[tab.ID] = &page{tab: tab.ID, thread: "th", backend: "node", target: stub,
			url: tab.URL, used: time.Now(), viewers: map[*Client]struct{}{}}
		m.mu.Unlock()

		res, err := m.ResizeWithTarget(ctx, "th", tab.ID, ResizeOptions{Target: TargetAuto, Width: intPtr(412), Height: intPtr(800)})
		if err != nil || res.Applied != "page" {
			t.Fatalf("resize shared without viewers = %q, %v; want page", res.Applied, err)
		}
		if w, h, ok := stub.viewport(); !ok || w != 412 || h != 800 {
			t.Fatalf("shared viewport = %d×%d (%v), want 412×800", w, h, ok)
		}
		st, err := m.State(ctx, "th")
		if err != nil {
			t.Fatal(err)
		}
		if st.ViewWidth != 0 {
			t.Fatalf("view_width = %d, want 0", st.ViewWidth)
		}
	})

	t.Run("native view sets panel width", func(t *testing.T) {
		m, ctx := newTestManager(t)
		tab, err := m.insert(ctx, "th", "https://usuario.test")
		if err != nil {
			t.Fatal(err)
		}
		c := &Client{m: m, thread: "th", desktop: true}
		seedDesktopView(m, tab.ID, "th", c)
		// Keep the seeded view out of the client list so notify needs no socket.
		m.mu.Lock()
		delete(m.threadLocked("th").clients, c)
		m.mu.Unlock()

		res, err := m.ResizeWithTarget(ctx, "th", tab.ID, ResizeOptions{Target: TargetAuto, Width: intPtr(412), Height: intPtr(0)})
		if err != nil || res.Applied != "panel" {
			t.Fatalf("resize native view = %q, %v; want panel", res.Applied, err)
		}
		st, err := m.State(ctx, "th")
		if err != nil {
			t.Fatal(err)
		}
		if st.ViewWidth != 412 {
			t.Fatalf("view_width = %d, want 412", st.ViewWidth)
		}
		res, err = m.ResizeWithTarget(ctx, "th", tab.ID, ResizeOptions{Target: TargetAuto, Width: intPtr(0), Height: intPtr(0)})
		if err != nil || res.Applied != "panel" {
			t.Fatalf("fill native panel = %q, %v; want panel", res.Applied, err)
		}
		if st, err = m.State(ctx, "th"); err != nil || st.ViewWidth != 0 {
			t.Fatalf("view_width after fill = %d, %v; want 0", st.ViewWidth, err)
		}
	})
}

func TestResizeTheme(t *testing.T) {
	m, ctx := newTestManager(t)
	internalStub := &stubTarget{}
	internalPage := seedInternal(m, "int_1", "th", internalStub, 1920, 1080)

	checkFeature := func(t *testing.T, stub *stubTarget, theme string) {
		t.Helper()
		features, ok := stub.emulatedFeatures()
		if !ok {
			t.Fatalf("theme %q did not call Emulation.setEmulatedMedia", theme)
		}
		if theme == "system" {
			if len(features) != 0 {
				t.Fatalf("system features = %v, want empty", features)
			}
			return
		}
		if len(features) != 1 {
			t.Fatalf("%s features = %v, want one", theme, features)
		}
		f, _ := features[0].(map[string]any)
		if f["name"] != "prefers-color-scheme" || f["value"] != theme {
			t.Fatalf("%s feature = %v", theme, f)
		}
	}

	for _, theme := range []string{"light", "dark"} {
		res, err := m.ResizeWithTarget(ctx, "th", "int_1", ResizeOptions{Target: TargetInternal, Theme: theme})
		if err != nil || res.Theme != theme || res.Applied != "" {
			t.Fatalf("theme %q on internal = %+v, %v", theme, res, err)
		}
		checkFeature(t, internalStub, theme)
		if internalPage.theme != theme {
			t.Fatalf("stored internal theme = %q, want %q", internalPage.theme, theme)
		}
		if n := internalStub.callsTo("Emulation.setDeviceMetricsOverride"); n != 0 {
			t.Fatalf("theme only resized the internal page %d times", n)
		}
	}
	res, err := m.ResizeWithTarget(ctx, "th", "int_1", ResizeOptions{Target: TargetInternal, Theme: "system"})
	if err != nil || res.Theme != "system" || res.Applied != "" {
		t.Fatalf("system theme on internal = %+v, %v", res, err)
	}
	checkFeature(t, internalStub, "system")

	// A theme also applies to a shared page and combines with a size.
	tab, err := m.insert(ctx, "th", "https://usuario.test")
	if err != nil {
		t.Fatal(err)
	}
	sharedStub := &stubTarget{}
	m.mu.Lock()
	m.init()
	m.live[tab.ID] = &page{tab: tab.ID, thread: "th", backend: "node", target: sharedStub,
		url: tab.URL, used: time.Now(), viewers: map[*Client]struct{}{}}
	m.mu.Unlock()
	res, err = m.ResizeWithTarget(ctx, "th", tab.ID, ResizeOptions{Target: TargetAuto, Theme: "dark", Width: intPtr(412), Height: intPtr(800)})
	if err != nil || res.Theme != "dark" || res.Applied != "page" {
		t.Fatalf("theme and size on shared = %+v, %v", res, err)
	}
	checkFeature(t, sharedStub, "dark")
	res, err = m.ResizeWithTarget(ctx, "th", tab.ID, ResizeOptions{Target: TargetAuto, Theme: "system"})
	if err != nil || res.Theme != "system" || res.Applied != "" {
		t.Fatalf("system theme on shared = %+v, %v", res, err)
	}
	checkFeature(t, sharedStub, "system")

	// An unknown theme fails without touching the page.
	before := sharedStub.callsTo("Emulation.setEmulatedMedia")
	if _, err := m.ResizeWithTarget(ctx, "th", tab.ID, ResizeOptions{Target: TargetAuto, Theme: "blue"}); err == nil || !strings.Contains(err.Error(), "tema") {
		t.Fatalf("invalid theme = %v, want a clear error", err)
	}
	if got := sharedStub.callsTo("Emulation.setEmulatedMedia"); got != before {
		t.Fatal("an invalid theme must not apply anything")
	}
	if _, err := m.ResizeWithTarget(ctx, "th", tab.ID, ResizeOptions{Target: TargetAuto}); err == nil {
		t.Fatal("resize without theme or size must fail")
	}
}

func adoptTestPage(m *Manager, tab, thread string, target Target, used time.Time, recording bool) *page {
	p := &page{tab: tab, thread: thread, backend: "node", internal: true, target: target,
		used: used, viewers: map[*Client]struct{}{}, recording: recording}
	m.adoptLive(p)
	return p
}

func TestAdoptLiveThreadLimit(t *testing.T) {
	m := &Manager{}
	base := time.Now().Add(-time.Hour)
	otherStub := &stubTarget{}
	other := adoptTestPage(m, "other", "other-thread", otherStub, base, false)
	stubs := map[string]*stubTarget{}
	for i := 1; i <= 4; i++ {
		stub := &stubTarget{}
		tab := "a" + string(rune('0'+i))
		stubs[tab] = stub
		adoptTestPage(m, tab, "thread-a", stub, base.Add(time.Duration(i)*time.Second), false)
	}
	fifthStub := &stubTarget{}
	fifth := adoptTestPage(m, "a5", "thread-a", fifthStub, base.Add(5*time.Second), false)

	if !stubs["a1"].isClosed() {
		t.Fatal("the oldest page of the thread must close first")
	}
	if otherStub.isClosed() {
		t.Fatal("a page of another thread must not close")
	}
	if fifthStub.isClosed() {
		t.Fatal("the newly adopted page must stay open")
	}
	m.mu.Lock()
	_, otherOpen := m.internal[other.tab]
	_, fifthOpen := m.internal[fifth.tab]
	m.mu.Unlock()
	if !otherOpen || !fifthOpen {
		t.Fatal("unexpected pages were closed")
	}
}

func TestAdoptLiveGlobalLimit(t *testing.T) {
	m := &Manager{}
	base := time.Now().Add(-time.Hour)

	// Five threads with two pages each stay open.
	stubs := []*stubTarget{}
	for th := 0; th < 5; th++ {
		for p := 0; p < 2; p++ {
			stub := &stubTarget{}
			stubs = append(stubs, stub)
			adoptTestPage(m, "t"+string(rune('a'+th))+string(rune('0'+p)), "thread-"+string(rune('a'+th)), stub, base.Add(time.Duration(th*2+p)*time.Second), false)
		}
	}
	for i, stub := range stubs {
		if stub.isClosed() {
			t.Fatalf("page %d of ten closed", i)
		}
	}
	m.mu.Lock()
	total := len(m.live) + len(m.internal)
	m.mu.Unlock()
	if total != 10 {
		t.Fatalf("live pages = %d, want 10", total)
	}

	// Twenty-five pages across threads with at most four each keep 24.
	m = &Manager{}
	firstStub := &stubTarget{}
	adoptTestPage(m, "p1", "g1", firstStub, base, false)
	for i := 2; i <= 24; i++ {
		th := (i-1)/4 + 1
		adoptTestPage(m, "p"+string(rune('a'+i)), "g"+string(rune('a'+th)), &stubTarget{}, base.Add(time.Duration(i)*time.Second), false)
	}
	lastStub := &stubTarget{}
	adoptTestPage(m, "p25", "g7", lastStub, base.Add(30*time.Second), false)
	if !firstStub.isClosed() {
		t.Fatal("the oldest page overall must close at the global limit")
	}
	if lastStub.isClosed() {
		t.Fatal("the newly adopted page must never close")
	}
	m.mu.Lock()
	total = len(m.live) + len(m.internal)
	m.mu.Unlock()
	if total != maxLive {
		t.Fatalf("live pages = %d, want %d", total, maxLive)
	}
}

func TestRecordingPageSurvivesLimits(t *testing.T) {
	m := &Manager{}
	base := time.Now().Add(-2 * time.Hour)

	// A recording page is not evicted when its thread exceeds four.
	recordingStub := &stubTarget{}
	recordingPage := adoptTestPage(m, "rec", "th", recordingStub, base, true)
	victimStub := &stubTarget{}
	victim := adoptTestPage(m, "v1", "th", victimStub, base.Add(time.Second), false)
	for i := 2; i <= 4; i++ {
		adoptTestPage(m, "v"+string(rune('0'+i)), "th", &stubTarget{}, base.Add(time.Duration(i)*time.Second), false)
	}
	adoptTestPage(m, "v5", "th", &stubTarget{}, base.Add(5*time.Second), false)
	if recordingStub.isClosed() {
		t.Fatal("a recording page must not be evicted by adoptLive")
	}
	if !victimStub.isClosed() {
		t.Fatal("the oldest non-recording page must close instead")
	}
	m.mu.Lock()
	_, recOpen := m.internal[recordingPage.tab]
	_, victimOpen := m.internal[victim.tab]
	m.mu.Unlock()
	if !recOpen || victimOpen {
		t.Fatalf("recording open = %v, victim open = %v", recOpen, victimOpen)
	}

	// reap does not close an idle recording page, but closes another idle page.
	idleStub := &stubTarget{}
	adoptTestPage(m, "idle", "th2", idleStub, base, false)
	m.reap()
	if recordingStub.isClosed() || !recOpen {
		t.Fatal("a recording page must survive reap")
	}
	if !idleStub.isClosed() {
		t.Fatal("an idle non-recording page must be closed by reap")
	}
}

func TestNativeOpenCancelledWithoutDesktop(t *testing.T) {
	m, ctx := newTestManager(t)
	tab, err := m.Add(ctx, "th", "https://example.org")
	if err != nil {
		t.Fatal(err)
	}
	wait, cancel := context.WithCancel(ctx)
	defer cancel()
	_, err = m.OpenWithOptions(wait, "th", OpenOptions{Target: TargetNative, URL: "https://example.net", Reveal: cancel})
	if err != context.Canceled {
		t.Fatalf("expected cancellation, got %v", err)
	}
	active, err := m.tab(ctx, "th", "")
	if err != nil || active.ID != tab.ID || active.URL != tab.URL || active.Backend != "" {
		t.Fatalf("unexpected navigation: %+v, %v", active, err)
	}
}
