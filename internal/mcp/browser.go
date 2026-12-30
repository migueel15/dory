package mcp

import (
	"bytes"
	"context"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/browser"
	"github.com/migueel15/dory/internal/i18n"
	"github.com/migueel15/dory/internal/mcp/toolindex"
)

const (
	browserOpenTimeout   = 45 * time.Second
	browserActionTimeout = 30 * time.Second
)

// pngImage is a tool result shown to the agent as an image.
type pngImage []byte

type browserTab struct {
	TabID  string `json:"tab_id,omitempty" jsonschema:"Tab to use; empty for the active tab"`
	Target string `json:"target,omitempty" jsonschema:"Target engine: auto (default), native (visible desktop panel), or internal (isolated headless Chromium)"`
}

type captureAfter struct {
	Screenshot        bool `json:"screenshot,omitempty" jsonschema:"Capture a PNG screenshot after the action completes and return it directly"`
	ScreenshotDelayMS int  `json:"screenshot_delay_ms,omitempty" jsonschema:"Milliseconds to wait after the action before taking the screenshot (default 0, max 5000)"`
	Show              bool `json:"show,omitempty" jsonschema:"When screenshot is true, publish the PNG in the thread instead of returning it privately"`
}

func captureAfterAction(ctx context.Context, s *Deps, id, tabID, target string, c captureAfter) (any, error) {
	if c.ScreenshotDelayMS > 0 {
		delay := min(c.ScreenshotDelayMS, 5000)
		select {
		case <-time.After(ms(delay)):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	sctx, cancel := context.WithTimeout(ctx, browserActionTimeout)
	defer cancel()
	png, err := s.Browser.ScreenshotWithOptions(sctx, id, browser.ScreenshotOptions{
		TabID:  tabID,
		Target: target,
	})
	if err != nil || !c.Show {
		return pngImage(png), err
	}
	a, err := s.Runtime.SaveAttachment(id, "captura.png", "image/png", bytes.NewReader(png))
	if err != nil {
		return nil, err
	}
	return map[string]any{"status": "shown", "image_render": map[string]any{"attachment_id": a.ID, "name": a.Name, "title": "Captura del navegador"}}, nil
}

// stepTiming is when a step of browser_act starts and how long it stays.
type stepTiming struct {
	AtMS    int       `json:"at_ms,omitempty" jsonschema:"Do not start before this time from the start of the call; max 60000"`
	After   int       `json:"after,omitempty" jsonschema:"Start after this step (from 1) of the other list has ended"`
	WaitFor *stepWait `json:"wait_for,omitempty" jsonschema:"After the action and before pause_ms, wait for one condition"`
	PauseMS int       `json:"pause_ms,omitempty" jsonschema:"Time to stay at the end of the step; max 5000"`
}

type mouseStep struct {
	X          float64 `json:"x,omitempty"`
	Y          float64 `json:"y,omitempty"`
	Selector   string  `json:"selector,omitempty"`
	DurationMS int     `json:"duration_ms,omitempty" jsonschema:"Time to arrive; by default it depends on the distance; max 5000"`
	Click      bool    `json:"click,omitempty" jsonschema:"Click on arrival"`
	Button     string  `json:"button,omitempty" jsonschema:"For click: left (default), right or middle"`
	Double     bool    `json:"double,omitempty" jsonschema:"For click: double click"`
	Press      bool    `json:"press,omitempty" jsonschema:"Press on arrival and hold it for the next steps"`
	Release    bool    `json:"release,omitempty" jsonschema:"Release on arrival what an earlier step pressed"`
	ScrollX    float64 `json:"scroll_x,omitempty"`
	ScrollY    float64 `json:"scroll_y,omitempty" jsonschema:"Turn the wheel smoothly on arrival, in pixels; positive scrolls down"`
	stepTiming
}

type keyStep struct {
	Text  string `json:"text,omitempty" jsonschema:"Type this in the focused element, key by key; a line break presses Enter"`
	KeyMS int    `json:"key_ms,omitempty" jsonschema:"Time per character of text; default 45, max 1000"`
	Key   string `json:"key,omitempty" jsonschema:"Or press a key, with modifiers: Enter, Escape, ArrowDown, F2, Control+a"`
	Down  bool   `json:"down,omitempty" jsonschema:"Keep a single key pressed until a later step with up"`
	Up    bool   `json:"up,omitempty" jsonschema:"Let go of a key pressed with down"`
	stepTiming
}

type stepWait struct {
	Selector   string `json:"selector,omitempty" jsonschema:"Until this CSS selector is visible, with text inside if text is given"`
	Text       string `json:"text,omitempty" jsonschema:"Until the page shows this text"`
	Gone       bool   `json:"gone,omitempty" jsonschema:"With selector or text: until it is no longer visible"`
	Event      string `json:"event,omitempty" jsonschema:"Until this DOM event fires anywhere in the page, counting from the start of the step: transitionend, animationend, a custom event…"`
	Expression string `json:"expression,omitempty" jsonschema:"Until this JavaScript expression is truthy; internal pages only"`
	TimeoutMS  int    `json:"timeout_ms,omitempty" jsonschema:"Default 10000, max 30000"`
}

func (w *stepWait) wait() *browser.MoveWait {
	if w == nil {
		return nil
	}
	return &browser.MoveWait{
		Selector: w.Selector, Text: w.Text, Gone: w.Gone, Event: w.Event, Expression: w.Expression, Timeout: ms(w.TimeoutMS),
	}
}

func ms(n int) time.Duration { return time.Duration(n) * time.Millisecond }

// internalTab reports whether a tab lives in the thread's isolated headless
// Chromium, whose pages never reach the user's native panel. It is a variable
// so tests can exercise the refusal without starting Chromium.
var internalTab = func(s *Deps, threadID, tabID string) bool {
	return s.Browser.IsInternalTab(threadID, tabID)
}

// addBrowser registers the tools of the thread's browser. They run on the
// node of the thread, whether the tab lives in the node's headless Chromium
// or in the desktop app where the user watches it.
func addBrowser(ts *toolset, s *Deps) {
	ts.group("browser", toolindex.ScopeAll)
	thread := func(ctx context.Context) (string, error) {
		id, _ := ctx.Value(threadKey{}).(string)
		if id == "" {
			return "", apperr.New(apperr.Invalid, "the browser only works inside a Dory thread")
		}
		if s.Browser == nil {
			return "", apperr.New(apperr.Unavailable, "this node has no browser")
		}
		return id, nil
	}
	reveal := func(id string, floating *bool) {
		if s.Notify != nil {
			s.Notify("browser", id, map[string]any{"action": "open", "floating": floating})
		}
	}
	add(ts, "browser_show", "Show an existing tab live without reloading. Use it when the user asks to show a page live; browser_show refuses internal pages because they are isolated from the native panel. Each connected client defaults to floating on small screens and the side panel on wide screens: leave floating unset for automatic layout, or set floating=true for picture-in-picture or false for the side panel. Internal headless pages cannot be shown here: open the URL without hidden or with target native to show it. Do not use the browser unasked to verify your own edits; close tabs you opened before replying unless the user asked.", func(ctx context.Context, in struct {
		browserTab
		Floating *bool `json:"floating,omitempty" jsonschema:"Override automatic layout: true to float over chat, false to dock"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		if in.TabID != "" && internalTab(s, id, in.TabID) {
			return nil, apperr.New(apperr.Invalid, "this page runs in the thread's isolated headless Chromium and is not part of the native panel; open the URL again with browser_open and target native (without hidden) to show it live")
		}
		if in.TabID != "" {
			if err := s.Browser.Activate(ctx, id, in.TabID); err != nil {
				return nil, err
			}
		} else {
			state, err := s.Browser.State(ctx, id)
			if err != nil {
				return nil, err
			}
			if len(state.Tabs) == 0 {
				return nil, apperr.New(apperr.Invalid, "no tabs to show, use browser_open first")
			}
		}
		reveal(id, in.Floating)
		return ok(nil)
	})
	add(ts, "browser_open", "Open a URL and show it live, floating on small screens and docked on wide screens unless hidden. target picks the engine: auto (default) prefers the thread's visible native panel and falls back to isolated headless Chromium, native opens the desktop panel and waits for a desktop view (use auto on mobile), internal always uses headless Chromium and never touches the user's panel. For screenshots or background navigation without opening or altering the user's panel, use hidden=true (or target internal) and browser_screenshot with show=true. The internal engine renders 1920x1080 by default; width and height override it. Desktop and node profiles are separate: if authentication is missing in one engine, say so instead of assuming it; never promise form or session continuity between native and internal. When asked to show a page live, use target auto without hidden for a new URL; use target native only when a desktop view is required, and if no desktop responds retry with auto instead of asking the user to open the panel.", func(ctx context.Context, in struct {
		URL      string `json:"url"`
		Floating *bool  `json:"floating,omitempty" jsonschema:"Override automatic layout: true to float over chat, false to dock"`
		Hidden   bool   `json:"hidden,omitempty" jsonschema:"Do not reveal the side panel; implies target internal"`
		NewTab   bool   `json:"new_tab,omitempty" jsonschema:"Open in a new tab instead of the active one"`
		Target   string `json:"target,omitempty" jsonschema:"Target engine: auto (default), native (visible desktop panel), or internal (isolated headless Chromium)"`
		Width    int    `json:"width,omitempty" jsonschema:"Viewport width in pixels for the internal engine, 1920 by default"`
		Height   int    `json:"height,omitempty" jsonschema:"Viewport height in pixels for the internal engine, 1080 by default"`
		captureAfter
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, browserOpenTimeout)
		defer cancel()
		target := in.Target
		if in.Hidden && target == "" {
			target = browser.TargetInternal
		}
		revealed := false
		tab, err := s.Browser.OpenWithOptions(ctx, id, browser.OpenOptions{
			Reveal: func() { revealed = true; reveal(id, in.Floating) },
			URL:    in.URL,
			NewTab: in.NewTab,
			Hidden: in.Hidden,
			Target: target,
			Width:  in.Width,
			Height: in.Height,
		})
		if err != nil {
			return nil, err
		}
		if !revealed && !in.Hidden && target != browser.TargetInternal {
			reveal(id, in.Floating)
		}
		if in.Screenshot {
			return captureAfterAction(ctx, s, id, tab.ID, target, in.captureAfter)
		}
		return tab, nil
	})
	add(ts, "browser_tabs", "List this thread's browser tabs and the active one.", func(ctx context.Context, _ struct{}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		return s.Browser.State(ctx, id)
	})
	add(ts, "browser_activate", "Bring a browser tab to the front.", func(ctx context.Context, in struct {
		TabID string `json:"tab_id"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		return ok(s.Browser.Activate(ctx, id, in.TabID))
	})
	add(ts, "browser_close", "Close a browser tab (shared or internal). target picks the engine (auto, native, internal).", func(ctx context.Context, in browserTab) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, browserActionTimeout)
		defer cancel()
		return ok(s.Browser.Close(ctx, id, in.TabID))
	})
	add(ts, "browser_navigate", "Go to a URL, back, forward or reload in a tab. target picks the engine (auto, native, internal).", func(ctx context.Context, in struct {
		browserTab
		To string `json:"to" jsonschema:"A URL, or back, forward or reload"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, browserOpenTimeout)
		defer cancel()
		return s.Browser.NavigateWithTarget(ctx, id, in.TabID, in.Target, in.To)
	})
	add(ts, "browser_screenshot", "Capture a tab as PNG, the viewport or the whole page. target picks the engine (auto, native, internal); width and height set the capture size, 1920x1080 by default on the internal engine, and full_page captures the whole document.", func(ctx context.Context, in struct {
		browserTab
		Show     bool `json:"show,omitempty" jsonschema:"Publish the PNG in the thread instead of returning it privately"`
		FullPage bool `json:"full_page,omitempty"`
		Width    int  `json:"width,omitempty" jsonschema:"Capture width in pixels, 1920 by default on the internal engine"`
		Height   int  `json:"height,omitempty" jsonschema:"Capture height in pixels, 1080 by default on the internal engine"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, browserActionTimeout)
		defer cancel()
		png, err := s.Browser.ScreenshotWithOptions(ctx, id, browser.ScreenshotOptions{
			TabID:    in.TabID,
			Target:   in.Target,
			FullPage: in.FullPage,
			Width:    in.Width,
			Height:   in.Height,
		})
		if err != nil || !in.Show {
			return pngImage(png), err
		}
		a, err := s.Runtime.SaveAttachment(id, "captura.png", "image/png", bytes.NewReader(png))
		if err != nil {
			return nil, err
		}
		return map[string]any{"status": "shown", "image_render": map[string]any{"attachment_id": a.ID, "name": a.Name, "title": "Captura del navegador"}}, nil
	})
	// browser_read keeps the visible text and elements small enough to stay
	// inline; callers can raise the caps when they need more.
	add(ts, "browser_read", "Read a tab as text: URL, title, visible text and clickable elements with their x, y. Prefer it to a screenshot. target picks the engine (auto, native, internal). Text and elements are capped by default with truncated and more when cut.", func(ctx context.Context, in struct {
		browserTab
		MaxChars    int `json:"max_chars,omitempty" jsonschema:"Max text characters; default 12000"`
		MaxElements int `json:"max_elements,omitempty" jsonschema:"Max clickable elements; default 80"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		page, err := s.Browser.ReadWithTarget(ctx, id, in.TabID, in.Target)
		if err != nil {
			return nil, err
		}
		maxChars, maxElements := in.MaxChars, in.MaxElements
		if maxChars <= 0 {
			maxChars = 12000
		}
		if maxElements <= 0 {
			maxElements = 80
		}
		out := map[string]any{
			"url": page.URL, "title": page.Title, "viewport": page.Viewport,
		}
		text := page.Text
		moreChars := 0
		if runes := []rune(text); len(runes) > maxChars {
			moreChars = len(runes) - maxChars
			text = string(runes[:maxChars])
		}
		out["text"] = text
		elements := page.Elements
		moreElements := 0
		if len(elements) > maxElements {
			moreElements = len(elements) - maxElements
			elements = elements[:maxElements]
		}
		out["elements"] = elements
		if moreChars+moreElements > 0 {
			out["truncated"] = true
			out["more"] = moreChars + moreElements
			if moreChars > 0 {
				out["more_chars"] = moreChars
			}
			if moreElements > 0 {
				out["more_elements"] = moreElements
			}
		}
		return out, nil
	})
	add(ts, "browser_console", "Read a tab's console messages, exceptions and failed network requests. Filters: level (minimum debug, log, info, warning or error, which includes exceptions and network), since_seconds, grep (Go regular expression) and limit (default 50), applied before the limit. target picks the engine (auto, native, internal). Returns truncated and more when older messages are left out.", func(ctx context.Context, in struct {
		browserTab
		Level        string `json:"level,omitempty" jsonschema:"Minimum level: debug, log, info, warning or error (includes exceptions and network)"`
		SinceSeconds int    `json:"since_seconds,omitempty" jsonschema:"Only messages from the last N seconds"`
		Grep         string `json:"grep,omitempty" jsonschema:"Go regular expression matched against the message text"`
		Limit        int    `json:"limit,omitempty" jsonschema:"Last messages to return; default 50"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		limit := in.Limit
		if limit <= 0 {
			limit = 50
		}
		q := browser.ConsoleQuery{Level: in.Level, Grep: in.Grep, Limit: limit}
		if in.SinceSeconds > 0 {
			q.Since = time.Now().Add(-time.Duration(in.SinceSeconds) * time.Second)
		}
		messages, more, err := s.Browser.ConsoleWithQuery(ctx, id, in.TabID, in.Target, q)
		if err != nil {
			return nil, err
		}
		out := map[string]any{"messages": messages}
		if more > 0 {
			out["truncated"] = true
			out["more"] = more
		}
		return out, nil
	})
	add(ts, "browser_click", "Click at x, y or on the element a CSS selector matches. target picks the engine (auto, native, internal). Set screenshot=true (with optional screenshot_delay_ms) to capture right after clicking in the same call.", func(ctx context.Context, in struct {
		browserTab
		X        float64 `json:"x,omitempty"`
		Y        float64 `json:"y,omitempty"`
		Selector string  `json:"selector,omitempty"`
		Double   bool    `json:"double,omitempty"`
		captureAfter
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		actCtx, cancel := context.WithTimeout(ctx, browserActionTimeout)
		defer cancel()
		if err := s.Browser.ClickWithTarget(actCtx, id, in.TabID, in.Target, in.X, in.Y, in.Selector, in.Double); err != nil {
			return nil, err
		}
		if in.Screenshot {
			return captureAfterAction(ctx, s, id, in.TabID, in.Target, in.captureAfter)
		}
		return ok(nil)
	})
	add(ts, "browser_type", "Type text into the focus or the element a CSS selector matches. target picks the engine (auto, native, internal).", func(ctx context.Context, in struct {
		browserTab
		Text     string `json:"text"`
		Selector string `json:"selector,omitempty"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		return ok(s.Browser.TypeWithTarget(ctx, id, in.TabID, in.Target, in.Text, in.Selector))
	})
	add(ts, "browser_key", "Press a key, with modifiers: Enter, Tab, Escape, Control+a… target picks the engine (auto, native, internal).", func(ctx context.Context, in struct {
		browserTab
		Key string `json:"key"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		return ok(s.Browser.KeyWithTarget(ctx, id, in.TabID, in.Target, in.Key))
	})
	add(ts, "browser_scroll", "Scroll a tab by dx, dy. target picks the engine (auto, native, internal).", func(ctx context.Context, in struct {
		browserTab
		X  float64 `json:"x,omitempty"`
		Y  float64 `json:"y,omitempty"`
		DX float64 `json:"dx,omitempty"`
		DY float64 `json:"dy,omitempty" jsonschema:"Positive scrolls down"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		return ok(s.Browser.ScrollWithTarget(ctx, id, in.TabID, in.Target, in.X, in.Y, in.DX, in.DY))
	})
	add(ts, "browser_hover", "Move the mouse from where it is to x, y or the element a CSS selector matches, with real events along the way, to reveal menus and tooltips. For several stops use browser_act. target picks the engine (auto, native, internal). Set screenshot=true (with optional screenshot_delay_ms) to capture right after moving in the same call.", func(ctx context.Context, in struct {
		browserTab
		X        float64 `json:"x,omitempty"`
		Y        float64 `json:"y,omitempty"`
		Selector string  `json:"selector,omitempty"`
		captureAfter
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		actCtx, cancel := context.WithTimeout(ctx, browserActionTimeout)
		defer cancel()
		if err := s.Browser.HoverWithTarget(actCtx, id, in.TabID, in.Target, in.X, in.Y, in.Selector); err != nil {
			return nil, err
		}
		if in.Screenshot {
			return captureAfterAction(ctx, s, id, in.TabID, in.Target, in.captureAfter)
		}
		return ok(nil)
	})
	add(ts, "browser_act", "Use the page as a person would, with the mouse and the keyboard at the same time: two lists of steps that run in parallel in one call, with no waits between steps. Prefer it to separate calls for flows, hovers, animations and recordings. Mouse steps move continuously, so everything they cross gets its hover, enter and leave events; a step goes to x, y or a selector (measured when it begins) or stays in place without them, and can click, press and release later to drag, or scroll. Keyboard steps type text key by key or press key combinations, and down/up hold a key, also for the mouse. A step can start at at_ms or after a step of the other list, and wait_for makes it react to the page: it stays, still pressing if it was, until something appears, disappears, fires or becomes true; prefer it to guessing a pause. Returns when each step ended and how long it waited. If a step fails, both lists stop, a native drag is cancelled and everything is released. On a touch page (browser_resize touch) the mouse is a finger: press with pause_ms is a long press, and releasing on arrival at another point is a swipe with inertia. target picks the engine (auto, native, internal). Set screenshot=true (with optional screenshot_delay_ms) to capture right after the flow finishes in the same call.", func(ctx context.Context, in struct {
		browserTab
		Mouse    []mouseStep `json:"mouse,omitempty" jsonschema:"Mouse steps in order, up to 50"`
		Keyboard []keyStep   `json:"keyboard,omitempty" jsonschema:"Keyboard steps in order, up to 50, in parallel with the mouse"`
		captureAfter
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		mouse := make([]browser.MoveStep, len(in.Mouse))
		for i, s := range in.Mouse {
			mouse[i] = browser.MoveStep{
				X: s.X, Y: s.Y, Selector: s.Selector, Duration: ms(s.DurationMS),
				Click: s.Click, Button: s.Button, Double: s.Double, Press: s.Press, Release: s.Release,
				ScrollX: s.ScrollX, ScrollY: s.ScrollY,
				WaitFor: s.WaitFor.wait(), Pause: ms(s.PauseMS), At: ms(s.AtMS), After: s.After,
			}
		}
		keys := make([]browser.KeyStep, len(in.Keyboard))
		for i, s := range in.Keyboard {
			keys[i] = browser.KeyStep{
				Text: s.Text, Interval: ms(s.KeyMS), Key: s.Key, Down: s.Down, Up: s.Up,
				WaitFor: s.WaitFor.wait(), Pause: ms(s.PauseMS), At: ms(s.AtMS), After: s.After,
			}
		}
		res, err := s.Browser.ActWithTarget(ctx, id, in.TabID, in.Target, mouse, keys)
		if err != nil {
			return nil, err
		}
		if in.Screenshot {
			return captureAfterAction(ctx, s, id, in.TabID, in.Target, in.captureAfter)
		}
		return res, nil
	})
	add(ts, "browser_drag", "Drag with the left button from from_x, from_y or the from selector to to_x, to_y or the to selector. target picks the engine (auto, native, internal).", func(ctx context.Context, in struct {
		browserTab
		FromX float64 `json:"from_x,omitempty"`
		FromY float64 `json:"from_y,omitempty"`
		From  string  `json:"from,omitempty"`
		ToX   float64 `json:"to_x,omitempty"`
		ToY   float64 `json:"to_y,omitempty"`
		To    string  `json:"to,omitempty"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		return ok(s.Browser.DragWithTarget(ctx, id, in.TabID, in.Target, in.FromX, in.FromY, in.ToX, in.ToY, in.From, in.To))
	})
	add(ts, "browser_select", "Choose an option by value or label in the <select> a CSS selector matches, firing input and change events. target picks the engine (auto, native, internal).", func(ctx context.Context, in struct {
		browserTab
		Selector string  `json:"selector"`
		Value    *string `json:"value,omitempty"`
		Label    *string `json:"label,omitempty"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		return ok(s.Browser.SelectWithTarget(ctx, id, in.TabID, in.Target, in.Selector, in.Value, in.Label))
	})
	add(ts, "browser_wait", "Wait until a CSS selector is visible or text appears in the page; with gone, wait until it disappears. Polls every 100 ms up to timeout_ms (default 10000, max 30000). Read-only. target picks the engine (auto, native, internal).", func(ctx context.Context, in struct {
		browserTab
		Selector  string `json:"selector,omitempty"`
		Text      string `json:"text,omitempty"`
		Gone      bool   `json:"gone,omitempty"`
		TimeoutMS int    `json:"timeout_ms,omitempty" jsonschema:"Milliseconds to wait; default 10000, max 30000"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		timeout := time.Duration(in.TimeoutMS) * time.Millisecond
		return ok(s.Browser.WaitWithTarget(ctx, id, in.TabID, in.Target, in.Selector, in.Text, in.Gone, timeout))
	})
	add(ts, "browser_upload", "Attach files to a file input in an internal page only (target must resolve to an internal page). Paths must be absolute regular files inside the thread's folder. target picks the engine (auto, native, internal).", func(ctx context.Context, in struct {
		browserTab
		Selector string   `json:"selector"`
		Paths    []string `json:"paths"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		var root string
		if s.Runtime != nil {
			root, _ = s.Runtime.Dir(ctx, id)
		}
		if root == "" {
			return nil, apperr.New(apperr.Invalid, i18n.Text("browser.hilo_sin_carpeta"))
		}
		return ok(s.Browser.UploadWithTarget(ctx, id, in.TabID, in.Target, root, in.Selector, in.Paths))
	})
	add(ts, "browser_eval", "Evaluate a JavaScript expression in an internal page only (target must resolve to an internal page); promises are awaited and exceptions return an error. Returns the JSON result, cut at 20000 characters with truncated=true. target picks the engine (auto, native, internal).", func(ctx context.Context, in struct {
		browserTab
		Expression string `json:"expression"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		return s.Browser.EvalWithTarget(ctx, id, in.TabID, in.Target, in.Expression)
	})
	add(ts, "browser_resize", "Resize a tab or emulate its color theme. On an internal page width and height set the Chromium viewport (200-4000; width 0 is refused; a missing dimension keeps the current page value). On a shared tab with viewers or a native view width sets the panel content width (0 fills the panel, or 200-4000) and ignores height. width and height are optional: without them the size does not change. theme emulates prefers-color-scheme with light, dark or system; system sends an empty features list so the page follows the OS. It works in both engines. Dory's own interface follows prefers-color-scheme only when its theme is system, which is the default in a new instance. Returns ok, applied (panel or page) when a size was set, and theme when a theme was set. touch=true turns an internal page into a phone's: no hover, coarse pointer, and click, drag, move and scroll use a real finger; touch=false restores the mouse. Reload if the page only checks for touch on load. Without size, theme or touch it fails. target picks the engine (auto, native, internal).", func(ctx context.Context, in struct {
		browserTab
		Width  *int   `json:"width,omitempty" jsonschema:"Viewport or panel width in pixels; 0 fills the panel, omit to keep the current width"`
		Height *int   `json:"height,omitempty" jsonschema:"Viewport height in pixels; omit to keep the current height"`
		Theme  string `json:"theme,omitempty" jsonschema:"Color theme: light, dark or system"`
		Touch  *bool  `json:"touch,omitempty" jsonschema:"Internal pages only: true for a touch phone page, false for a mouse"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		res, err := s.Browser.ResizeWithTarget(ctx, id, in.TabID, browser.ResizeOptions{
			Target: in.Target,
			Width:  in.Width,
			Height: in.Height,
			Theme:  in.Theme,
			Touch:  in.Touch,
		})
		if err != nil {
			return nil, err
		}
		out := map[string]any{"ok": true}
		if res.Theme != "" {
			out["theme"] = res.Theme
		}
		if in.Touch != nil {
			out["touch"] = *in.Touch
		}
		if res.Applied != "" {
			out["applied"] = res.Applied
		}
		return out, nil
	})
	add(ts, "browser_record_start", "Start recording an internal page as WebM video with the agent cursor and click rings, saved as a thread attachment when stopped. Only internal pages can be recorded, one recording per page; max_seconds defaults to 60 and is capped at 120. The recording also cuts itself at 24 MB. target picks the engine (auto, native, internal).", func(ctx context.Context, in struct {
		browserTab
		MaxSeconds int `json:"max_seconds,omitempty" jsonschema:"Maximum recording length in seconds; default 60, max 120"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		err = s.Browser.RecordStart(ctx, id, browser.RecordOptions{
			TabID:      in.TabID,
			Target:     in.Target,
			MaxSeconds: in.MaxSeconds,
		})
		if err != nil {
			return nil, err
		}
		return map[string]any{"recording": true}, nil
	})
	add(ts, "browser_record_stop", "Stop an internal page recording and save the WebM video as the thread attachment grabacion.webm. show defaults to true and publishes the video in the thread with its video_render reference; with show=false it only saves it with status saved. Returns path, seconds, bytes and truncated when the recording cut itself by time or size. target picks the engine (auto, native, internal).", func(ctx context.Context, in struct {
		browserTab
		Title string `json:"title,omitempty" jsonschema:"Optional caption title shown with the video"`
		Show  *bool  `json:"show,omitempty" jsonschema:"Publish the video in the thread; true by default"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		res, err := s.Browser.RecordStop(ctx, id, in.TabID, in.Target)
		if err != nil {
			return nil, err
		}
		title := strings.TrimSpace(in.Title)
		if title == "" {
			title = "Grabación del navegador"
		}
		a, err := s.Runtime.SaveAttachment(id, "grabacion.webm", "video/webm", bytes.NewReader(res.Video))
		if err != nil {
			return nil, err
		}
		show := in.Show == nil || *in.Show
		out := map[string]any{
			"status":  "saved",
			"path":    a.Path,
			"seconds": res.Seconds,
			"bytes":   res.Bytes,
		}
		if res.Truncated {
			out["truncated"] = true
		}
		if show {
			out["status"] = "shown"
			out["video_render"] = map[string]any{
				"attachment_id": a.ID,
				"name":          a.Name,
				"title":         title,
			}
		}
		return out, nil
	})
}

func ok(err error) (any, error) {
	if err != nil {
		return nil, err
	}
	return map[string]bool{"ok": true}, nil
}
