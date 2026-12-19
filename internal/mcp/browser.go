package mcp

import (
	"bytes"
	"context"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/browser"
	"github.com/migueel15/dory/internal/mcp/toolindex"
)

// pngImage is a tool result shown to the agent as an image.
type pngImage []byte

type browserTab struct {
	TabID  string `json:"tab_id,omitempty" jsonschema:"Tab to use; empty for the active tab"`
	Target string `json:"target,omitempty" jsonschema:"Target engine: auto (default), native (visible desktop panel), or internal (isolated headless Chromium)"`
}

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
	add(ts, "browser_show", "Show an existing tab live without reloading. Each connected client defaults to floating on small screens and the side panel on wide screens. Internal headless pages are isolated from the native panel: open the URL without hidden or with target native to show it.", func(ctx context.Context, in struct {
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
	add(ts, "browser_open", "Open a URL and show it live, floating on small screens and docked on wide screens unless hidden. target picks the engine: auto (default) prefers the thread's visible native panel and falls back to isolated headless Chromium, native opens the desktop panel and waits for a desktop view (use auto on mobile), internal always uses headless Chromium and never touches the user's panel. The internal engine renders 1920x1080 by default; width and height override it.", func(ctx context.Context, in struct {
		URL      string `json:"url"`
		Floating *bool  `json:"floating,omitempty" jsonschema:"Override automatic layout: true to float over chat, false to dock"`
		Hidden   bool   `json:"hidden,omitempty" jsonschema:"Do not reveal the side panel; implies target internal"`
		NewTab   bool   `json:"new_tab,omitempty" jsonschema:"Open in a new tab instead of the active one"`
		Target   string `json:"target,omitempty" jsonschema:"Target engine: auto (default), native (visible desktop panel), or internal (isolated headless Chromium)"`
		Width    int    `json:"width,omitempty" jsonschema:"Viewport width in pixels for the internal engine, 1920 by default"`
		Height   int    `json:"height,omitempty" jsonschema:"Viewport height in pixels for the internal engine, 1080 by default"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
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
	add(ts, "browser_read", "Read a tab as text: URL, title, visible text and clickable elements with their x, y. Prefer it to a screenshot. target picks the engine (auto, native, internal).", func(ctx context.Context, in browserTab) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		return s.Browser.ReadWithTarget(ctx, id, in.TabID, in.Target)
	})
	add(ts, "browser_console", "Read a tab's last console messages and exceptions. target picks the engine (auto, native, internal).", func(ctx context.Context, in browserTab) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		return s.Browser.ConsoleWithTarget(ctx, id, in.TabID, in.Target)
	})
	add(ts, "browser_click", "Click at x, y or on the element a CSS selector matches. target picks the engine (auto, native, internal).", func(ctx context.Context, in struct {
		browserTab
		X        float64 `json:"x,omitempty"`
		Y        float64 `json:"y,omitempty"`
		Selector string  `json:"selector,omitempty"`
		Double   bool    `json:"double,omitempty"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		return ok(s.Browser.ClickWithTarget(ctx, id, in.TabID, in.Target, in.X, in.Y, in.Selector, in.Double))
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
	add(ts, "browser_resize", "Set a tab's viewport size. target picks the engine (auto, native, internal).", func(ctx context.Context, in struct {
		browserTab
		Width  int `json:"width"`
		Height int `json:"height"`
	}) (any, error) {
		id, err := thread(ctx)
		if err != nil {
			return nil, err
		}
		return ok(s.Browser.ResizeWithTarget(ctx, id, in.TabID, in.Target, in.Width, in.Height))
	})
}

func ok(err error) (any, error) {
	if err != nil {
		return nil, err
	}
	return map[string]bool{"ok": true}, nil
}
