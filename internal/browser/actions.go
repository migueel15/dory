package browser

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/migueel15/dory/internal/i18n"
	"regexp"
	"strings"
	"time"
)

func evaluate(ctx context.Context, t Target, expr string, out any) error {
	raw, err := t.Call(ctx, "Runtime.evaluate", map[string]any{"expression": expr, "returnByValue": true, "awaitPromise": true})
	if err != nil {
		return err
	}
	var r struct {
		Result struct {
			Value json.RawMessage `json:"value"`
		} `json:"result"`
		ExceptionDetails *struct {
			Text      string `json:"text"`
			Exception struct {
				Description string `json:"description"`
			} `json:"exception"`
		} `json:"exceptionDetails"`
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		return err
	}
	if r.ExceptionDetails != nil {
		return fmt.Errorf("javascript: %s %s", r.ExceptionDetails.Text, r.ExceptionDetails.Exception.Description)
	}
	if out == nil || len(r.Result.Value) == 0 {
		return nil
	}
	return json.Unmarshal(r.Result.Value, out)
}

// waitLoad waits a little for the page to finish loading; slow pages are
// returned as they are.
func waitLoad(ctx context.Context, t Target) {
	deadline := time.Now().Add(10 * time.Second)
	time.Sleep(150 * time.Millisecond)
	for time.Now().Before(deadline) && ctx.Err() == nil {
		var state string
		if evaluate(ctx, t, "document.readyState", &state) == nil && state == "complete" {
			return
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func navigate(ctx context.Context, t Target, url string) error {
	raw, err := t.Call(ctx, "Page.navigate", map[string]string{"url": url})
	if err != nil {
		return err
	}
	var r struct {
		ErrorText string `json:"errorText"`
	}
	json.Unmarshal(raw, &r)
	if r.ErrorText != "" {
		return fmt.Errorf(i18n.Text("browser.no_pudo_abrir"), url, r.ErrorText)
	}
	waitLoad(ctx, t)
	return nil
}

// use returns the live page of a tab for reading.
func (m *Manager) use(ctx context.Context, threadID, tabID string) (*page, error) {
	t, err := m.tab(ctx, threadID, tabID)
	if err != nil {
		return nil, err
	}
	return m.ensure(ctx, threadID, t.ID)
}

// act returns the live page of a tab for an action of the agent, refused
// while the user has the control, and shows the agent cursor at x, y.
func (m *Manager) act(ctx context.Context, threadID, tabID string) (*page, error) {
	m.mu.Lock()
	uc := m.threadLocked(threadID).userControl
	m.mu.Unlock()
	if uc {
		return nil, ErrUserControl
	}
	return m.use(ctx, threadID, tabID)
}

// internalPage returns the hidden page tabID of the thread.
func (m *Manager) internalPage(threadID, tabID string) (*page, error) {
	if tabID == "" {
		return nil, errors.New("el destino internal necesita el id de una página interna")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.init()
	p := m.internal[tabID]
	if p == nil || p.thread != threadID {
		return nil, fmt.Errorf(i18n.Text("browser.no_existe_pestana_este"), tabID)
	}
	p.used = time.Now()
	return p, nil
}

// nativePage returns the live page of a native view the user actually sees:
// a parked or zero-size view is not a native destination.
func (m *Manager) nativePage(threadID, tabID string) (*page, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.init()
	for c := range m.threadLocked(threadID).clients {
		if !c.desktop || !c.visible || c.visibleTab == "" {
			continue
		}
		if tabID != "" && c.visibleTab != tabID {
			continue
		}
		p := m.live[c.visibleTab]
		if p == nil || p.thread != threadID {
			continue
		}
		if dt, ok := p.target.(*desktopTarget); !ok || dt.c != c {
			continue
		}
		p.used = time.Now()
		return p, nil
	}
	return nil, errNoNativeView
}

// resolvePage returns the page an action works on. Internal pages are never
// the user's panel, so the user's control does not block them.
func (m *Manager) resolvePage(ctx context.Context, threadID, tabID, target string, acting bool) (*page, error) {
	n, err := normalizeTarget(target)
	if err != nil {
		return nil, err
	}
	switch n {
	case TargetInternal:
		return m.internalPage(threadID, tabID)
	case TargetNative:
		return m.nativePage(threadID, tabID)
	}
	if p, err := m.internalPage(threadID, tabID); err == nil {
		return p, nil
	}
	if acting {
		return m.act(ctx, threadID, tabID)
	}
	return m.use(ctx, threadID, tabID)
}

// cursor draws the agent's virtual mouse in the page and moves it to x, y,
// so whoever watches sees where the agent acts, in either engine.
func (m *Manager) cursor(ctx context.Context, p *page, x, y float64) {
	for _, c := range m.clients(p.thread) {
		c.send(map[string]any{"t": "agent", "tab": p.tab, "x": x, "y": y})
	}
	m.mu.Lock()
	recording := p.recording
	m.mu.Unlock()
	js := fmt.Sprintf(`(() => {
  const id = "__dory_agent_cursor";
  let c = document.getElementById(id);
  if (!c) {
    c = document.createElement("div");
    c.id = id;
    c.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transition:transform .3s ease,opacity .3s;will-change:transform";
    c.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M3 2l7.5 19 2.6-7.7L21 10.6z" fill="#6d5dfc" stroke="white" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.documentElement.appendChild(c);
  }
  c.style.opacity = "1";
  c.style.transform = "translate(%fpx, %fpx)";
  clearTimeout(window.__doryCursor);
  if (!%t) {
    window.__doryCursor = setTimeout(() => { c.style.opacity = "0"; }, 4000);
  }
})()`, x, y, recording)
	if evaluate(ctx, p.target, js, nil) == nil {
		time.Sleep(320 * time.Millisecond)
	}
}

const hideCursor = `(() => { const c = document.getElementById("__dory_agent_cursor"); if (c) { c.style.transition = "none"; c.style.opacity = "0"; } })()`

// Navigate moves the tab to url, or back, forward or reload.
func (m *Manager) Navigate(ctx context.Context, threadID, tabID, to string) (Tab, error) {
	return m.NavigateWithTarget(ctx, threadID, tabID, TargetAuto, to)
}

// NavigateWithTarget moves the tab in the requested engine to url.
func (m *Manager) NavigateWithTarget(ctx context.Context, threadID, tabID, target, to string) (Tab, error) {
	p, err := m.resolvePage(ctx, threadID, tabID, target, true)
	if err != nil {
		return Tab{}, err
	}
	return m.move(ctx, p, to)
}

func (m *Manager) move(ctx context.Context, p *page, to string) (Tab, error) {
	var err error
	switch to {
	case "back":
		err = evaluate(ctx, p.target, "history.back()", nil)
		waitLoad(ctx, p.target)
	case "forward":
		err = evaluate(ctx, p.target, "history.forward()", nil)
		waitLoad(ctx, p.target)
	case "reload":
		_, err = p.target.Call(ctx, "Page.reload", nil)
		waitLoad(ctx, p.target)
	default:
		err = navigate(ctx, p.target, normalizeURL(to))
	}
	if err != nil {
		return Tab{}, err
	}
	return m.tabOf(ctx, p)
}

// Screenshot captures the tab as PNG, the visible part or the whole page.
func (m *Manager) Screenshot(ctx context.Context, threadID, tabID string, fullPage bool) ([]byte, error) {
	return m.ScreenshotWithOptions(ctx, threadID, ScreenshotOptions{TabID: tabID, Target: TargetAuto, FullPage: fullPage})
}

// ScreenshotWithOptions captures a page. A hidden page of the node's
// Chromium is laid out at the requested size, or 1920×1080; a native view is
// captured as the user sees it, never resized.
func (m *Manager) ScreenshotWithOptions(ctx context.Context, threadID string, opts ScreenshotOptions) ([]byte, error) {
	target, err := normalizeTarget(opts.Target)
	if err != nil {
		return nil, err
	}
	p, err := m.resolvePage(ctx, threadID, opts.TabID, target, false)
	if err != nil {
		return nil, err
	}
	evaluate(ctx, p.target, hideCursor, nil)
	if p.internal || target == TargetInternal {
		width, height := p.width, p.height
		if width <= 0 || height <= 0 {
			width, height = 1920, 1080
		}
		if opts.Width > 0 && opts.Height > 0 {
			width, height = opts.Width, opts.Height
		}
		if err := setViewport(ctx, p.target, width, height); err != nil {
			return nil, err
		}
	}
	params := map[string]any{"format": "png"}
	if opts.FullPage {
		raw, err := p.target.Call(ctx, "Page.getLayoutMetrics", nil)
		if err != nil {
			return nil, err
		}
		var lm struct {
			CSSContentSize struct {
				Width  float64 `json:"width"`
				Height float64 `json:"height"`
			} `json:"cssContentSize"`
		}
		json.Unmarshal(raw, &lm)
		params["captureBeyondViewport"] = true
		params["clip"] = map[string]any{"x": 0, "y": 0, "width": lm.CSSContentSize.Width, "height": min(lm.CSSContentSize.Height, 16000), "scale": 1}
	}
	raw, err := p.target.Call(ctx, "Page.captureScreenshot", params)
	if err != nil {
		return nil, err
	}
	var r struct {
		Data string `json:"data"`
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		return nil, err
	}
	return base64.StdEncoding.DecodeString(r.Data)
}

// Page is what browser_read returns.
type Page struct {
	URL      string    `json:"url"`
	Title    string    `json:"title"`
	Viewport [2]int    `json:"viewport"`
	Text     string    `json:"text"`
	Elements []Element `json:"elements"`
}

// Element is an interactive element in the viewport, with the center to click.
type Element struct {
	Tag   string `json:"tag"`
	Role  string `json:"role,omitempty"`
	Text  string `json:"text,omitempty"`
	Href  string `json:"href,omitempty"`
	Value string `json:"value,omitempty"`
	X     int    `json:"x"`
	Y     int    `json:"y"`
}

const readJS = `(() => {
  const clip = (s, n) => (s || "").replace(/\s+/g, " ").trim().slice(0, n);
  const els = [];
  for (const e of document.querySelectorAll("a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[contenteditable=true],[onclick]")) {
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) continue;
    const st = getComputedStyle(e);
    if (st.visibility === "hidden" || st.display === "none") continue;
    els.push({ tag: e.tagName.toLowerCase(), role: e.getAttribute("role") || e.type || "", text: clip(e.innerText || e.getAttribute("aria-label") || e.placeholder || e.title, 80), href: e.href ? String(e.href).slice(0, 200) : "", value: "value" in e && e.type !== "password" ? clip(String(e.value), 80) : "", x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
    if (els.length >= 150) break;
  }
  return { url: location.href, title: document.title, viewport: [innerWidth, innerHeight], text: clip(document.body ? document.body.innerText : "", 20000), elements: els };
})()`

// Read returns the text of the page and the interactive elements in view.
func (m *Manager) Read(ctx context.Context, threadID, tabID string) (Page, error) {
	return m.ReadWithTarget(ctx, threadID, tabID, TargetAuto)
}

// ReadWithTarget reads the page of the requested engine.
func (m *Manager) ReadWithTarget(ctx context.Context, threadID, tabID, target string) (Page, error) {
	var out Page
	p, err := m.resolvePage(ctx, threadID, tabID, target, false)
	if err != nil {
		return out, err
	}
	err = evaluate(ctx, p.target, readJS, &out)
	return out, err
}

// ConsoleQuery filters console entries before limiting them.
type ConsoleQuery struct {
	Level string
	Since time.Time
	Grep  string
	Limit int
}

// Console returns the last console entries of the page.
func (m *Manager) Console(ctx context.Context, threadID, tabID string) ([]ConsoleEntry, error) {
	return m.ConsoleWithTarget(ctx, threadID, tabID, TargetAuto)
}

// ConsoleWithTarget returns the console entries of the page of the requested
// engine.
func (m *Manager) ConsoleWithTarget(ctx context.Context, threadID, tabID, target string) ([]ConsoleEntry, error) {
	entries, _, err := m.ConsoleWithQuery(ctx, threadID, tabID, target, ConsoleQuery{})
	return entries, err
}

// ConsoleWithQuery returns the console entries of a page after filtering and
// limiting; more counts older matching entries left out.
func (m *Manager) ConsoleWithQuery(ctx context.Context, threadID, tabID, target string, q ConsoleQuery) ([]ConsoleEntry, int, error) {
	p, err := m.resolvePage(ctx, threadID, tabID, target, false)
	if err != nil {
		return nil, 0, err
	}
	m.mu.Lock()
	entries := append([]ConsoleEntry(nil), p.console...)
	m.mu.Unlock()
	return FilterConsole(entries, q)
}

// FilterConsole applies the level, time and regular expression filters before
// the limit; more is the number of older matching entries left out.
func FilterConsole(entries []ConsoleEntry, q ConsoleQuery) ([]ConsoleEntry, int, error) {
	minRank := 0
	if strings.TrimSpace(q.Level) != "" {
		rank, ok := consoleLevelRank(strings.ToLower(strings.TrimSpace(q.Level)))
		if !ok {
			return nil, 0, fmt.Errorf(i18n.Text("browser.nivel_consola_desconocido"), q.Level)
		}
		minRank = rank
	}
	var re *regexp.Regexp
	if q.Grep != "" {
		var err error
		re, err = regexp.Compile(q.Grep)
		if err != nil {
			return nil, 0, fmt.Errorf(i18n.Text("browser.grep_no_valido"), q.Grep, err)
		}
	}
	out := make([]ConsoleEntry, 0, len(entries))
	for _, e := range entries {
		if entryRank(e.Level) < minRank {
			continue
		}
		if !q.Since.IsZero() && e.Time.Before(q.Since) {
			continue
		}
		if re != nil && !re.MatchString(e.Text) {
			continue
		}
		out = append(out, e)
	}
	more := 0
	if q.Limit > 0 && len(out) > q.Limit {
		more = len(out) - q.Limit
		out = out[len(out)-q.Limit:]
	}
	return out, more, nil
}

func consoleLevelRank(level string) (int, bool) {
	switch level {
	case "debug":
		return 0, true
	case "log", "info":
		return 1, true
	case "warning":
		return 2, true
	case "error":
		return 3, true
	}
	return 0, false
}

func entryRank(level string) int {
	switch level {
	case "debug":
		return 0
	case "warning":
		return 2
	case "error", "exception", "network":
		return 3
	default:
		return 1
	}
}

// center returns the middle of the element that selector matches, scrolled
// into view.
func center(ctx context.Context, t Target, selector string) (float64, float64, error) {
	sel, _ := json.Marshal(selector)
	var r *struct{ X, Y float64 }
	err := evaluate(ctx, t, fmt.Sprintf(`(() => { const e = document.querySelector(%s); if (!e) return null; e.scrollIntoView({block: "center", inline: "center"}); const r = e.getBoundingClientRect(); return { X: r.left + r.width / 2, Y: r.top + r.height / 2 }; })()`, sel), &r)
	if err != nil {
		return 0, 0, err
	}
	if r == nil {
		return 0, 0, fmt.Errorf(i18n.Text("browser.ningun_elemento_coincide"), selector)
	}
	return r.X, r.Y, nil
}

func mouse(ctx context.Context, t Target, kind string, x, y float64, extra map[string]any) error {
	params := map[string]any{"type": kind, "x": x, "y": y, "button": "left", "clickCount": 1}
	for k, v := range extra {
		params[k] = v
	}
	if kind == "mouseMoved" || kind == "mouseWheel" {
		params["button"] = "none"
	}
	_, err := t.Call(ctx, "Input.dispatchMouseEvent", params)
	return err
}

// Click clicks at x, y or on the element that selector matches.
func (m *Manager) Click(ctx context.Context, threadID, tabID string, x, y float64, selector string, double bool) error {
	return m.ClickWithTarget(ctx, threadID, tabID, TargetAuto, x, y, selector, double)
}

// ClickWithTarget clicks in the page of the requested engine.
func (m *Manager) ClickWithTarget(ctx context.Context, threadID, tabID, target string, x, y float64, selector string, double bool) error {
	p, err := m.resolvePage(ctx, threadID, tabID, target, true)
	if err != nil {
		return err
	}
	if selector != "" {
		if x, y, err = center(ctx, p.target, selector); err != nil {
			return err
		}
	}
	m.cursor(ctx, p, x, y)
	m.clickPulse(ctx, p, x, y)
	if err := mouse(ctx, p.target, "mouseMoved", x, y, nil); err != nil {
		return err
	}
	clicks := 1
	if double {
		clicks = 2
	}
	for i := 1; i <= clicks; i++ {
		if err := mouse(ctx, p.target, "mousePressed", x, y, map[string]any{"clickCount": i}); err != nil {
			return err
		}
		if err := mouse(ctx, p.target, "mouseReleased", x, y, map[string]any{"clickCount": i}); err != nil {
			return err
		}
	}
	time.Sleep(150 * time.Millisecond)
	return nil
}

// Type writes text where the focus is, or in the element of selector.
func (m *Manager) Type(ctx context.Context, threadID, tabID, text, selector string) error {
	return m.TypeWithTarget(ctx, threadID, tabID, TargetAuto, text, selector)
}

// TypeWithTarget writes text in the page of the requested engine.
func (m *Manager) TypeWithTarget(ctx context.Context, threadID, tabID, target, text, selector string) error {
	p, err := m.resolvePage(ctx, threadID, tabID, target, true)
	if err != nil {
		return err
	}
	if selector != "" {
		x, y, err := center(ctx, p.target, selector)
		if err != nil {
			return err
		}
		m.cursor(ctx, p, x, y)
		sel, _ := json.Marshal(selector)
		if err := evaluate(ctx, p.target, fmt.Sprintf(`document.querySelector(%s).focus()`, sel), nil); err != nil {
			return err
		}
	}
	_, err = p.target.Call(ctx, "Input.insertText", map[string]string{"text": text})
	return err
}

var keys = map[string]struct {
	code string
	num  int
}{
	"Enter": {"Enter", 13}, "Tab": {"Tab", 9}, "Escape": {"Escape", 27}, "Backspace": {"Backspace", 8}, "Delete": {"Delete", 46},
	"ArrowUp": {"ArrowUp", 38}, "ArrowDown": {"ArrowDown", 40}, "ArrowLeft": {"ArrowLeft", 37}, "ArrowRight": {"ArrowRight", 39},
	"Home": {"Home", 36}, "End": {"End", 35}, "PageUp": {"PageUp", 33}, "PageDown": {"PageDown", 34}, " ": {"Space", 32},
}

// Key presses a key with optional modifiers, such as "Enter" or "Control+a".
func (m *Manager) Key(ctx context.Context, threadID, tabID, combo string) error {
	return m.KeyWithTarget(ctx, threadID, tabID, TargetAuto, combo)
}

// KeyWithTarget presses a key in the page of the requested engine.
func (m *Manager) KeyWithTarget(ctx context.Context, threadID, tabID, target, combo string) error {
	p, err := m.resolvePage(ctx, threadID, tabID, target, true)
	if err != nil {
		return err
	}
	parts := strings.Split(combo, "+")
	key := parts[len(parts)-1]
	if key == "" && strings.HasSuffix(combo, "+") {
		key = "+"
	}
	mods := 0
	for _, mod := range parts[:len(parts)-1] {
		switch strings.ToLower(mod) {
		case "alt":
			mods |= 1
		case "ctrl", "control":
			mods |= 2
		case "meta", "cmd", "command":
			mods |= 4
		case "shift":
			mods |= 8
		}
	}
	if strings.EqualFold(key, "space") {
		key = " "
	}
	down := map[string]any{"type": "keyDown", "key": key, "modifiers": mods}
	if k, ok := keys[key]; ok {
		down["code"], down["windowsVirtualKeyCode"] = k.code, k.num
		if key == "Enter" {
			down["text"] = "\r"
		} else if key == " " {
			down["text"] = " "
		}
	} else if len([]rune(key)) == 1 {
		r := []rune(key)[0]
		up := strings.ToUpper(key)
		down["windowsVirtualKeyCode"] = int([]rune(up)[0])
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' {
			down["code"] = "Key" + up
		}
		if mods&(2|4|1) == 0 {
			down["text"] = key
		}
	} else {
		return fmt.Errorf("tecla desconocida %q", key)
	}
	if _, err := p.target.Call(ctx, "Input.dispatchKeyEvent", down); err != nil {
		return err
	}
	upEv := map[string]any{"type": "keyUp", "key": key, "modifiers": mods, "code": down["code"], "windowsVirtualKeyCode": down["windowsVirtualKeyCode"]}
	_, err = p.target.Call(ctx, "Input.dispatchKeyEvent", upEv)
	return err
}

// Scroll scrolls by dx, dy pixels at x, y (the middle of the view by default).
func (m *Manager) Scroll(ctx context.Context, threadID, tabID string, x, y, dx, dy float64) error {
	return m.ScrollWithTarget(ctx, threadID, tabID, TargetAuto, x, y, dx, dy)
}

// ScrollWithTarget scrolls in the page of the requested engine.
func (m *Manager) ScrollWithTarget(ctx context.Context, threadID, tabID, target string, x, y, dx, dy float64) error {
	p, err := m.resolvePage(ctx, threadID, tabID, target, true)
	if err != nil {
		return err
	}
	if x == 0 && y == 0 {
		var vp [2]float64
		evaluate(ctx, p.target, "[innerWidth, innerHeight]", &vp)
		x, y = vp[0]/2, vp[1]/2
	}
	m.cursor(ctx, p, x, y)
	err = mouse(ctx, p.target, "mouseWheel", x, y, map[string]any{"deltaX": dx, "deltaY": dy})
	time.Sleep(200 * time.Millisecond)
	return err
}

// ResizeOptions is how ResizeWithTarget changes the size or color theme of a
// page. A nil Width or Height keeps that dimension as it is.
type ResizeOptions struct {
	Target string
	Width  *int
	Height *int
	Theme  string
}

// ResizeResult reports what ResizeWithTarget applied.
type ResizeResult struct {
	Applied string `json:"applied,omitempty"`
	Theme   string `json:"theme,omitempty"`
}

func normalizeTheme(theme string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(theme)) {
	case "":
		return "", nil
	case "light", "dark", "system":
		return strings.ToLower(strings.TrimSpace(theme)), nil
	}
	return "", fmt.Errorf(i18n.Text("browser.tema_desconocido"), theme)
}

// applyTheme sets prefers-color-scheme on the page; system clears the
// emulated features so the page follows the OS again.
func applyTheme(ctx context.Context, t Target, theme string) error {
	features := []map[string]string{}
	if theme == "light" || theme == "dark" {
		features = append(features, map[string]string{"name": "prefers-color-scheme", "value": theme})
	}
	_, err := t.Call(ctx, "Emulation.setEmulatedMedia", map[string]any{"features": features})
	return err
}

// Resize sets the viewport of a headless page.
func (m *Manager) Resize(ctx context.Context, threadID, tabID string, width, height int) error {
	_, err := m.ResizeWithTarget(ctx, threadID, tabID, ResizeOptions{Target: TargetAuto, Width: &width, Height: &height})
	return err
}

// ResizeWithTarget resizes the viewport of a headless page, or the panel
// width of a shared tab with viewers or a native view, and can emulate the
// page color theme in both engines.
func (m *Manager) ResizeWithTarget(ctx context.Context, threadID, tabID string, opts ResizeOptions) (ResizeResult, error) {
	theme, err := normalizeTheme(opts.Theme)
	if err != nil {
		return ResizeResult{}, err
	}
	sizeGiven := opts.Width != nil || opts.Height != nil
	if theme == "" && !sizeGiven {
		return ResizeResult{}, errors.New(i18n.Text("browser.elige_tema_o_tamano"))
	}
	p, err := m.resolvePage(ctx, threadID, tabID, opts.Target, true)
	if err != nil {
		return ResizeResult{}, err
	}
	if sizeGiven {
		m.mu.Lock()
		recording := p.recording
		m.mu.Unlock()
		if recording {
			return ResizeResult{}, errors.New(i18n.Text("browser.redimensionar_grabando"))
		}
	}
	var out ResizeResult
	panel := false
	width, height := 0, 0
	if sizeGiven {
		m.mu.Lock()
		hasViewers := len(p.viewers) > 0
		m.mu.Unlock()
		panel = p.backend == "desktop" || hasViewers
		if panel {
			if opts.Width != nil {
				width = *opts.Width
				if !validViewWidth(width) {
					return ResizeResult{}, errors.New(i18n.Text("browser.tamano_debe_estar_entre"))
				}
			}
		} else {
			if p.internal && opts.Width != nil && *opts.Width == 0 {
				return ResizeResult{}, errors.New(i18n.Text("browser.pagina_interna_necesita_ancho"))
			}
			if p.internal {
				width, height = p.width, p.height
				if width <= 0 || height <= 0 {
					width, height = 1920, 1080
				}
			} else {
				var vp [2]int
				if evaluate(ctx, p.target, "[innerWidth, innerHeight]", &vp) == nil {
					width, height = vp[0], vp[1]
				}
				if width <= 0 {
					width = 1280
				}
				if height <= 0 {
					height = 800
				}
			}
			if opts.Width != nil {
				width = *opts.Width
			}
			if opts.Height != nil {
				height = *opts.Height
			}
			if width < 200 || height < 200 || width > 4000 || height > 4000 {
				return ResizeResult{}, errors.New(i18n.Text("browser.tamano_debe_estar_entre"))
			}
		}
	}
	if theme != "" {
		if err := applyTheme(ctx, p.target, theme); err != nil {
			return ResizeResult{}, err
		}
		m.mu.Lock()
		m.init()
		p.theme = theme
		m.themes[p.tab] = theme
		m.mu.Unlock()
		out.Theme = theme
	}
	if sizeGiven {
		if panel {
			if opts.Width != nil {
				m.mu.Lock()
				t := m.threadLocked(threadID)
				changed := t.viewWidth != width
				t.viewWidth = width
				m.mu.Unlock()
				if changed {
					m.notify(threadID)
				}
				out.Applied = "panel"
			}
		} else {
			if err := setViewport(ctx, p.target, width, height); err != nil {
				return ResizeResult{}, err
			}
			if p.internal {
				m.mu.Lock()
				p.width, p.height = width, height
				m.mu.Unlock()
			}
			out.Applied = "page"
		}
	}
	return out, nil
}
