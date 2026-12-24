package browser

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/i18n"
)

const maxEvalChars = 20000

// EvalResult is the JSON value an expression returned in an internal page.
// When the value is cut, Result holds the truncated JSON text as a string.
type EvalResult struct {
	Result    json.RawMessage `json:"result"`
	Truncated bool            `json:"truncated,omitempty"`
}

// Hover moves the mouse over x, y or the element that selector matches.
func (m *Manager) Hover(ctx context.Context, threadID, tabID string, x, y float64, selector string) error {
	return m.HoverWithTarget(ctx, threadID, tabID, TargetAuto, x, y, selector)
}

// HoverWithTarget moves the mouse in the page of the requested engine.
func (m *Manager) HoverWithTarget(ctx context.Context, threadID, tabID, target string, x, y float64, selector string) error {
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
	if err := mouse(ctx, p.target, "mouseMoved", x, y, nil); err != nil {
		return err
	}
	time.Sleep(100 * time.Millisecond)
	return nil
}

// Drag presses the left button at the starting point, moves in twelve steps
// and releases at the end.
func (m *Manager) Drag(ctx context.Context, threadID, tabID string, fromX, fromY, toX, toY float64, from, to string) error {
	return m.DragWithTarget(ctx, threadID, tabID, TargetAuto, fromX, fromY, toX, toY, from, to)
}

// DragWithTarget drags in the page of the requested engine.
func (m *Manager) DragWithTarget(ctx context.Context, threadID, tabID, target string, fromX, fromY, toX, toY float64, from, to string) error {
	p, err := m.resolvePage(ctx, threadID, tabID, target, true)
	if err != nil {
		return err
	}
	if from != "" {
		if fromX, fromY, err = center(ctx, p.target, from); err != nil {
			return err
		}
	}
	if to != "" {
		if toX, toY, err = center(ctx, p.target, to); err != nil {
			return err
		}
	}
	m.cursor(ctx, p, fromX, fromY)
	x, y := fromX, fromY
	defer func() { m.notifyAgentCursor(p, x, y) }()
	if err := mouse(ctx, p.target, "mouseMoved", fromX, fromY, nil); err != nil {
		return err
	}
	if err := dragMouse(ctx, p.target, "mousePressed", x, y, 1); err != nil {
		return err
	}
	released := false
	release := func() error {
		rctx := ctx
		var cancel context.CancelFunc
		if ctx.Err() != nil {
			rctx, cancel = context.WithTimeout(context.Background(), timeoutShort)
			defer cancel()
		}
		return dragMouse(rctx, p.target, "mouseReleased", x, y, 0)
	}
	defer func() {
		if !released {
			_ = release()
		}
	}()
	m.setAgentCursor(ctx, p, x, y, false)
	defer func() { m.setAgentCursor(ctx, p, x, y, true) }()
	for i := 1; i <= 12; i++ {
		f := float64(i) / 12
		x = fromX + (toX-fromX)*f
		y = fromY + (toY-fromY)*f
		if err := dragMouse(ctx, p.target, "mouseMoved", x, y, 1); err != nil {
			return err
		}
		m.setAgentCursor(ctx, p, x, y, false)
		time.Sleep(16 * time.Millisecond)
	}
	if err := release(); err != nil {
		return err
	}
	released = true
	return nil
}

// dragMouse sends a mouse event that keeps button left on moves while the
// drag button is held, which HTML5 drag and drop requires.
func dragMouse(ctx context.Context, t Target, kind string, x, y float64, buttons int) error {
	params := map[string]any{"type": kind, "x": x, "y": y, "button": "left", "buttons": buttons, "clickCount": 1}
	_, err := t.Call(ctx, "Input.dispatchMouseEvent", params)
	return err
}

func (m *Manager) notifyAgentCursor(p *page, x, y float64) {
	for _, c := range m.clients(p.thread) {
		c.send(map[string]any{"t": "agent", "tab": p.tab, "x": x, "y": y})
	}
}

// setAgentCursor moves the visible agent cursor without the 320 ms wait of
// cursor, with its transition disabled during the drag and restored after.
func (m *Manager) setAgentCursor(ctx context.Context, p *page, x, y float64, restore bool) {
	js := fmt.Sprintf(`(() => {
  const c = document.getElementById("__dory_agent_cursor");
  if (!c) return;
  c.style.transition = "none";
  c.style.transform = "translate(%fpx, %fpx)";
  c.style.opacity = "1";
})()`, x, y)
	if restore {
		m.mu.Lock()
		recording := p.recording
		m.mu.Unlock()
		js = fmt.Sprintf(`(() => {
  const c = document.getElementById("__dory_agent_cursor");
  if (!c) return;
  c.style.transition = "transform .3s ease,opacity .3s";
  c.style.transform = "translate(%fpx, %fpx)";
  c.style.opacity = "1";
  clearTimeout(window.__doryCursor);
  if (!%t) {
    window.__doryCursor = setTimeout(() => { c.style.opacity = "0"; }, 4000);
  }
})()`, x, y, recording)
	}
	evaluate(ctx, p.target, js, nil)
}

// Select chooses an option of the <select> that selector matches, by value or
// by label, and fires input and change events that bubble.
func (m *Manager) Select(ctx context.Context, threadID, tabID, selector string, value, label *string) error {
	return m.SelectWithTarget(ctx, threadID, tabID, TargetAuto, selector, value, label)
}

// SelectWithTarget chooses an option in the page of the requested engine.
func (m *Manager) SelectWithTarget(ctx context.Context, threadID, tabID, target, selector string, value, label *string) error {
	if selector == "" {
		return errors.New(i18n.Text("browser.select_sin_selector"))
	}
	if value == nil && label == nil {
		return errors.New(i18n.Text("browser.select_sin_opcion"))
	}
	p, err := m.resolvePage(ctx, threadID, tabID, target, true)
	if err != nil {
		return err
	}
	sel, _ := json.Marshal(selector)
	val, _ := json.Marshal(value)
	lab, _ := json.Marshal(label)
	js := fmt.Sprintf(`(() => {
  const selector = %s, wantValue = %s, wantLabel = %s;
  const el = document.querySelector(selector);
  if (!el) return {error: "missing"};
  if (el.tagName !== "SELECT") return {error: "not_select"};
  const opts = Array.from(el.options);
  let option = null;
  if (wantValue !== null) option = opts.find(o => o.value === wantValue) || null;
  else if (wantLabel !== null) option = opts.find(o => o.label === wantLabel || o.text === wantLabel || (o.textContent || "").trim() === wantLabel) || null;
  if (!option) return {error: "no_option", options: opts.slice(0, 20).map(o => (o.label || o.textContent || "").trim())};
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
  setter.call(el, option.value);
  el.dispatchEvent(new Event("input", {bubbles: true}));
  el.dispatchEvent(new Event("change", {bubbles: true}));
  return {ok: true};
})()`, sel, val, lab)
	var r struct {
		Ok      bool     `json:"ok"`
		Error   string   `json:"error"`
		Options []string `json:"options"`
	}
	if err := evaluate(ctx, p.target, js, &r); err != nil {
		return err
	}
	switch r.Error {
	case "":
		if !r.Ok {
			return errors.New(i18n.Text("browser.select_sin_opcion"))
		}
		return nil
	case "missing":
		return fmt.Errorf(i18n.Text("browser.ningun_elemento_coincide"), selector)
	case "not_select":
		return fmt.Errorf(i18n.Text("browser.no_es_select"), selector)
	case "no_option":
		wanted := ""
		if value != nil {
			wanted = *value
		} else if label != nil {
			wanted = *label
		}
		options := strings.Join(r.Options, ", ")
		if options == "" {
			options = i18n.Text("browser.sin_opciones")
		}
		return fmt.Errorf(i18n.Text("browser.opcion_no_existe"), wanted, selector, options)
	}
	return errors.New(i18n.Text("browser.select_sin_opcion"))
}

// Wait waits until the selector is visible or the text appears, or until it is
// gone when gone is set. A timeout of zero means 10 seconds, capped at 30.
func (m *Manager) Wait(ctx context.Context, threadID, tabID, selector, text string, gone bool, timeout time.Duration) error {
	return m.WaitWithTarget(ctx, threadID, tabID, TargetAuto, selector, text, gone, timeout)
}

// WaitWithTarget waits in the page of the requested engine. It tolerates the
// page navigating while it waits.
func (m *Manager) WaitWithTarget(ctx context.Context, threadID, tabID, target, selector, text string, gone bool, timeout time.Duration) error {
	if selector == "" && text == "" {
		return errors.New(i18n.Text("browser.espera_necesita_selector_texto"))
	}
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	if timeout > 30*time.Second {
		timeout = 30 * time.Second
	}
	p, err := m.resolvePage(ctx, threadID, tabID, target, false)
	if err != nil {
		return err
	}
	sel, _ := json.Marshal(selector)
	txt, _ := json.Marshal(text)
	js := fmt.Sprintf(`(() => {
  const selector = %s, text = %s;
  const visible = el => {
    if (!el) return false;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  if (selector) {
    const el = document.querySelector(selector);
    if (!el || !visible(el)) return false;
    if (text) return (el.innerText || el.textContent || "").includes(text);
    return true;
  }
  return !!(document.body && (document.body.innerText || "").includes(text));
})()`, sel, txt)
	deadline := time.Now().Add(timeout)
	for {
		var ok bool
		if err := evaluate(ctx, p.target, js, &ok); err == nil {
			if gone && !ok {
				return nil
			}
			if !gone && ok {
				return nil
			}
		}
		if !time.Now().Before(deadline) {
			break
		}
		timer := time.NewTimer(100 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	expected := waitExpectation(selector, text)
	if gone {
		return fmt.Errorf(i18n.Text("browser.espera_agoto_gone"), timeout, expected)
	}
	return fmt.Errorf(i18n.Text("browser.espera_agoto"), timeout, expected)
}

func waitExpectation(selector, text string) string {
	switch {
	case selector != "" && text != "":
		return fmt.Sprintf(i18n.Text("browser.espera_texto_en"), text, selector)
	case selector != "":
		return fmt.Sprintf(i18n.Text("browser.espera_elemento"), selector)
	default:
		return fmt.Sprintf(i18n.Text("browser.espera_texto"), text)
	}
}

// Upload attaches files to a file input of an internal page. Paths must be
// absolute regular files inside root after resolving symlinks.
func (m *Manager) Upload(ctx context.Context, threadID, tabID, root, selector string, paths []string) error {
	return m.UploadWithTarget(ctx, threadID, tabID, TargetAuto, root, selector, paths)
}

// UploadWithTarget attaches files in an internal page only. root is the
// thread's folder.
func (m *Manager) UploadWithTarget(ctx context.Context, threadID, tabID, target, root, selector string, paths []string) error {
	p, err := m.resolvePage(ctx, threadID, tabID, target, true)
	if err != nil {
		return err
	}
	if !p.internal {
		return fmt.Errorf(i18n.Text("browser.solo_paginas_internas"), "browser_upload")
	}
	if selector == "" {
		return errors.New(i18n.Text("browser.upload_sin_selector"))
	}
	files, err := validateUploadPaths(root, paths)
	if err != nil {
		return err
	}
	raw, err := p.target.Call(ctx, "DOM.getDocument", map[string]any{"depth": 0})
	if err != nil {
		return err
	}
	var doc struct {
		Root struct {
			NodeID int `json:"nodeId"`
		} `json:"root"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return err
	}
	raw, err = p.target.Call(ctx, "DOM.querySelector", map[string]any{"nodeId": doc.Root.NodeID, "selector": selector})
	if err != nil {
		return err
	}
	var q struct {
		NodeID int `json:"nodeId"`
	}
	if err := json.Unmarshal(raw, &q); err != nil {
		return err
	}
	if q.NodeID == 0 {
		return fmt.Errorf(i18n.Text("browser.ningun_elemento_coincide"), selector)
	}
	_, err = p.target.Call(ctx, "DOM.setFileInputFiles", map[string]any{"nodeId": q.NodeID, "files": files})
	return err
}

func validateUploadPaths(root string, paths []string) ([]string, error) {
	if root == "" {
		return nil, errors.New(i18n.Text("browser.hilo_sin_carpeta"))
	}
	if len(paths) == 0 {
		return nil, errors.New(i18n.Text("browser.upload_sin_rutas"))
	}
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return nil, fmt.Errorf(i18n.Text("browser.upload_carpeta_invalida"), err)
	}
	info, err := os.Stat(realRoot)
	if err != nil || !info.IsDir() {
		if err == nil {
			err = os.ErrInvalid
		}
		return nil, fmt.Errorf(i18n.Text("browser.upload_carpeta_invalida"), err)
	}
	out := make([]string, len(paths))
	for i, path := range paths {
		if !filepath.IsAbs(path) {
			return nil, fmt.Errorf(i18n.Text("browser.ruta_debe_ser_absoluta"), path)
		}
		real, err := filepath.EvalSymlinks(path)
		if err != nil {
			return nil, fmt.Errorf(i18n.Text("browser.upload_archivo_invalido"), path, err)
		}
		info, err := os.Stat(real)
		if err != nil {
			return nil, fmt.Errorf(i18n.Text("browser.upload_archivo_invalido"), path, err)
		}
		if !info.Mode().IsRegular() {
			return nil, fmt.Errorf(i18n.Text("browser.upload_no_regular"), path)
		}
		rel, err := filepath.Rel(realRoot, real)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
			return nil, fmt.Errorf(i18n.Text("browser.upload_fuera_carpeta"), path)
		}
		out[i] = real
	}
	return out, nil
}

// Eval evaluates an expression in an internal page, awaiting promises. Page
// exceptions return an error.
func (m *Manager) Eval(ctx context.Context, threadID, tabID, expression string) (EvalResult, error) {
	return m.EvalWithTarget(ctx, threadID, tabID, TargetAuto, expression)
}

// EvalWithTarget evaluates JavaScript in an internal page only.
func (m *Manager) EvalWithTarget(ctx context.Context, threadID, tabID, target, expression string) (EvalResult, error) {
	p, err := m.resolvePage(ctx, threadID, tabID, target, true)
	if err != nil {
		return EvalResult{}, err
	}
	if !p.internal {
		return EvalResult{}, fmt.Errorf(i18n.Text("browser.solo_paginas_internas"), "browser_eval")
	}
	var raw json.RawMessage
	if err := evaluate(ctx, p.target, expression, &raw); err != nil {
		return EvalResult{}, err
	}
	if len(raw) == 0 {
		raw = json.RawMessage("null")
	}
	out := EvalResult{Result: raw}
	if runes := []rune(string(raw)); len(runes) > maxEvalChars {
		quoted, _ := json.Marshal(string(runes[:maxEvalChars]))
		out.Result = quoted
		out.Truncated = true
	}
	return out, nil
}
