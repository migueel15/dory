package browser

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/migueel15/dory/internal/i18n"
)

//go:embed drag.js
var dragJS string

const (
	mouseFrame       = 16 * time.Millisecond
	mousePress       = 70 * time.Millisecond
	fingerTravel     = 250 * time.Millisecond
	holdBeat         = 40 * time.Millisecond
	maxMoveSteps     = 50
	defaultMoveWait  = 10 * time.Second
	maxMoveWait      = 30 * time.Second
	maxMovePause     = 5 * time.Second
	maxMoveDuration  = 5 * time.Second
	maxTargetChasing = 3
)

// MoveStep is one stop of a mouse or finger path: a point or the element that
// Selector matches, or where it already is when both are missing. Duration is
// the time to reach it (zero picks one from the distance) and Pause the time
// to stay after its action. Press holds the button, or the finger, for the
// next steps until one with Release. WaitFor stays, still pressing if it was,
// until the page reacts, before Pause.
type MoveStep struct {
	X, Y     float64
	Selector string
	Duration time.Duration
	Pause    time.Duration
	Click    bool
	Press    bool
	Release  bool
	WaitFor  *MoveWait
}

// MoveWait is what a step waits for, one of: Selector visible (with Text
// inside when given) or Text shown, or not with Gone; Expression true; or a
// DOM Event that has fired since the step began.
type MoveWait struct {
	Selector, Text string
	Gone           bool
	Expression     string
	Event          string
	Timeout        time.Duration
}

// MoveTiming tells when a step ended, from the start of the path, and how
// long its WaitFor took.
type MoveTiming struct {
	Step     int   `json:"step"`
	EndedMS  int64 `json:"ended_ms"`
	WaitedMS int64 `json:"waited_ms,omitempty"`
}

func (w *MoveWait) valid() bool {
	kinds := 0
	for _, given := range []bool{w.Selector != "" || w.Text != "", w.Expression != "", w.Event != ""} {
		if given {
			kinds++
		}
	}
	return kinds == 1 && (!w.Gone || w.Selector != "" || w.Text != "") && w.Timeout >= 0 && w.Timeout <= maxMoveWait
}

func (w *MoveWait) expectation() string {
	switch {
	case w.Event != "":
		return fmt.Sprintf(i18n.Text("browser.move_espera_evento"), w.Event)
	case w.Expression != "":
		return fmt.Sprintf(i18n.Text("browser.move_espera_expresion"), w.Expression)
	}
	return waitExpectation(w.Selector, w.Text)
}

// listen starts counting the event of w from now.
func (w *MoveWait) listen(ctx context.Context, p *page) error {
	return evaluate(ctx, p.target, fmt.Sprintf(`(() => {
  const name = %q, seen = window.__doryEvents ??= {};
  if (!(name in seen)) window.addEventListener(name, () => { seen[name]++; }, true);
  seen[name] = 0;
})()`, w.Event), nil)
}

// waitFor returns as soon as w is met, holding meanwhile.
func (m *Manager) waitFor(ctx context.Context, p *page, w *MoveWait, held bool) error {
	js := visibleJS(w.Selector, w.Text)
	if w.Event != "" {
		js = fmt.Sprintf("(window.__doryEvents?.[%q] ?? 0) > 0", w.Event)
	} else if w.Expression != "" {
		js = "Promise.resolve(" + w.Expression + "\n).then(Boolean)"
	}
	timeout := w.Timeout
	if timeout == 0 {
		timeout = defaultMoveWait
	}
	deadline := time.Now().Add(timeout)
	for {
		var met bool
		err := evaluate(ctx, p.target, js, &met)
		if err == nil && met != w.Gone {
			return nil
		}
		if err != nil && w.Expression != "" {
			return err
		}
		if time.Now().After(deadline) {
			key := "browser.espera_agoto"
			if w.Gone {
				key = "browser.espera_agoto_gone"
			}
			return fmt.Errorf(i18n.Text(key), timeout, w.expectation())
		}
		if err := m.hold(ctx, p, holdBeat, held); err != nil {
			return err
		}
	}
}

// hold stays in place for d. A held mouse keeps reporting where it is, as a
// hand does: a native drag only tells the page it is over it on every move.
func (m *Manager) hold(ctx context.Context, p *page, d time.Duration, held bool) error {
	m.mu.Lock()
	x, y, touch := p.mouseX, p.mouseY, p.touch
	m.mu.Unlock()
	if !held || touch {
		return pause(ctx, d)
	}
	for end := time.Now().Add(d); ; {
		left := time.Until(end)
		if left <= 0 {
			return ctx.Err()
		}
		if err := pause(ctx, min(left, holdBeat)); err != nil {
			return err
		}
		if err := dragMouse(ctx, p.target, "mouseMoved", x, y, 1); err != nil {
			return err
		}
	}
}

func checkSteps(steps []MoveStep) error {
	if len(steps) == 0 || len(steps) > maxMoveSteps {
		return fmt.Errorf(i18n.Text("browser.move_pasos"), maxMoveSteps)
	}
	held := false
	for i, s := range steps {
		if s.Duration < 0 || s.Duration > maxMoveDuration || s.Pause < 0 || s.Pause > maxMovePause {
			return errors.New(i18n.Text("browser.move_tiempos"))
		}
		if s.Click && (s.Press || s.Release || held) || s.Press && (s.Release || held) || s.Release && !held {
			return fmt.Errorf(i18n.Text("browser.move_boton"), i+1)
		}
		if s.WaitFor != nil && !s.WaitFor.valid() {
			return fmt.Errorf(i18n.Text("browser.move_espera"), i+1)
		}
		held = (held || s.Press) && !s.Release
	}
	if held {
		return errors.New(i18n.Text("browser.move_sin_soltar"))
	}
	return nil
}

// MoveWithTarget takes the mouse through every step in one go, so the page
// gets the enter, move and leave events of all it crosses. On a touch page
// it is a finger, which the page only notices while it presses.
func (m *Manager) MoveWithTarget(ctx context.Context, threadID, tabID, target string, steps []MoveStep) ([]MoveTiming, error) {
	if err := checkSteps(steps); err != nil {
		return nil, err
	}
	var held *page
	defer func() {
		if held != nil {
			// Dropping halfway could act on the page: cancel a native drag.
			cctx, cancel := context.WithTimeout(context.Background(), timeoutShort)
			defer cancel()
			held.target.Call(cctx, "Input.cancelDragging", nil)
			_ = m.lift(ctx, held)
		}
	}()
	start := time.Now()
	timings := make([]MoveTiming, 0, len(steps))
	for i, s := range steps {
		timing := MoveTiming{Step: i + 1}
		// Resolved on every step: the user may take the control midway.
		p, err := m.resolvePage(ctx, threadID, tabID, target, true)
		if err == nil && held != nil && held != p {
			err = errors.New(i18n.Text("browser.move_pagina_cambiada"))
		}
		if err == nil && s.WaitFor != nil && s.WaitFor.Expression != "" && !p.internal {
			err = fmt.Errorf(i18n.Text("browser.solo_paginas_internas"), "wait_for expression")
		}
		if err == nil {
			tabID = p.tab
			if s.WaitFor != nil && s.WaitFor.Event != "" {
				err = s.WaitFor.listen(ctx, p)
			}
			if err == nil {
				err = m.step(ctx, p, s, held != nil)
			}
			if s.Press && err == nil {
				held = p
			} else if s.Release && err == nil {
				held = nil
			}
		}
		if err == nil && s.WaitFor != nil {
			from := time.Now()
			err = m.waitFor(ctx, p, s.WaitFor, held != nil)
			timing.WaitedMS = time.Since(from).Milliseconds()
		}
		if err == nil {
			err = m.hold(ctx, p, s.Pause, held != nil)
		}
		if err != nil {
			return nil, fmt.Errorf(i18n.Text("browser.move_paso"), i+1, err)
		}
		timing.EndedMS = time.Since(start).Milliseconds()
		timings = append(timings, timing)
	}
	return timings, nil
}

func (m *Manager) step(ctx context.Context, p *page, s MoveStep, held bool) error {
	x, y := s.X, s.Y
	m.mu.Lock()
	if s.Selector == "" && x == 0 && y == 0 && p.mousePlaced {
		x, y = p.mouseX, p.mouseY
	}
	touch := p.touch
	m.mu.Unlock()
	curve := ease
	if touch && s.Release {
		// A finger that lifts while still moving throws the content.
		curve = throw
	}
	x, y, err := m.glideTo(ctx, p, x, y, s.Selector, held, s.Duration, curve)
	switch {
	case err != nil:
		return err
	case s.Click:
		return m.press(ctx, p, x, y, 1)
	case s.Press:
		return m.contact(ctx, p, contactDown, x, y)
	case s.Release:
		return m.lift(ctx, p)
	}
	return nil
}

// glideTo moves the mouse to x, y or to the element that selector matches,
// following it when what the mouse crosses on its way moves it. While held it
// neither scrolls the page nor follows, since what it drags covers the
// target and pushes its neighbors. It returns where the mouse ended.
func (m *Manager) glideTo(ctx context.Context, p *page, x, y float64, selector string, held bool, d time.Duration, curve func(float64) float64) (float64, float64, error) {
	if selector == "" {
		return x, y, m.glide(ctx, p, x, y, held, d, curve)
	}
	x, y, err := center(ctx, p.target, selector, !held)
	if err != nil {
		return x, y, err
	}
	for i := 0; ; i++ {
		if err := m.glide(ctx, p, x, y, held, d, curve); err != nil || held || i == maxTargetChasing {
			return x, y, err
		}
		nx, ny, err := center(ctx, p.target, selector, false)
		if err != nil {
			return x, y, err
		}
		if math.Hypot(nx-x, ny-y) < 2 {
			return x, y, nil
		}
		x, y, d = nx, ny, 0
	}
}

// glide moves the mouse from where it is to x, y in a straight line at the
// pace of curve. Every point is a real event and the drawn cursor follows it.
// held is set while the left button, or the finger, is down.
func (m *Manager) glide(ctx context.Context, p *page, x, y float64, held bool, d time.Duration, curve func(float64) float64) error {
	for _, c := range m.clients(p.thread) {
		c.send(map[string]any{"t": "agent", "tab": p.tab, "x": x, "y": y})
	}
	m.mu.Lock()
	fromX, fromY, placed, touch := p.mouseX, p.mouseY, p.mousePlaced, p.touch
	m.mu.Unlock()
	if touch && !held {
		// A finger in the air touches nothing: it only takes time to arrive.
		if d <= 0 {
			d = fingerTravel
		}
		if placed && math.Hypot(x-fromX, y-fromY) < 1 {
			d = 0
		}
		m.place(p, x, y)
		return pause(ctx, d)
	}
	var vp [2]float64
	if evaluate(ctx, p.target, "[innerWidth, innerHeight]", &vp) == nil && vp[0] > 0 && vp[1] > 0 {
		if !placed {
			// The first time it comes in from the bottom edge.
			fromX, fromY = vp[0]/2, vp[1]-1
		}
		fromX, fromY = min(fromX, vp[0]-1), min(fromY, vp[1]-1)
		if held {
			x, y = max(0, min(x, vp[0]-1)), max(0, min(y, vp[1]-1))
		}
	} else if !placed {
		fromX, fromY = x, y
	}
	distance := math.Hypot(x-fromX, y-fromY)
	if d <= 0 {
		d = glideDuration(distance)
	}
	steps := max(1, int(d/mouseFrame))
	if distance < 1 {
		if held {
			return nil
		}
		steps = 1
	}
	start := time.Now()
	for i := 1; i <= steps; i++ {
		f := curve(float64(i) / float64(steps))
		px, py := fromX+(x-fromX)*f, fromY+(y-fromY)*f
		var err error
		if held {
			err = m.contact(ctx, p, contactMove, px, py)
		} else {
			m.drawCursor(ctx, p, px, py)
			err = mouse(ctx, p.target, "mouseMoved", px, py, nil)
			m.place(p, px, py)
		}
		if err != nil {
			return err
		}
		// A slow page delays the path; it never skips points of it.
		if err := pause(ctx, time.Until(start.Add(time.Duration(i)*mouseFrame))); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) place(p *page, x, y float64) {
	m.mu.Lock()
	p.mouseX, p.mouseY, p.mousePlaced = x, y, true
	m.mu.Unlock()
}

const (
	contactDown = iota
	contactMove
	contactUp
)

// contact presses, drags or lifts the left button, or the finger on a touch
// page, at x, y.
func (m *Manager) contact(ctx context.Context, p *page, kind int, x, y float64) error {
	m.place(p, x, y)
	m.mu.Lock()
	touch := p.touch
	m.mu.Unlock()
	if !touch {
		m.drawCursor(ctx, p, x, y)
		buttons := 1
		if kind == contactUp {
			buttons = 0
		}
		// The desktop view already shows the drag image of the system.
		drawn := p.backend != "desktop"
		if drawn && kind == contactDown {
			evaluate(ctx, p.target, dragJS, nil)
		}
		err := dragMouse(ctx, p.target, [...]string{"mousePressed", "mouseMoved", "mouseReleased"}[kind], x, y, buttons)
		if drawn && kind == contactUp {
			evaluate(ctx, p.target, "window.__doryDrag?.end()", nil)
		}
		return err
	}
	points := []map[string]any{}
	if kind == contactUp {
		m.hideTouch(ctx, p)
	} else {
		m.drawCursor(ctx, p, x, y)
		points = append(points, map[string]any{"x": x, "y": y, "id": 1, "radiusX": 10, "radiusY": 10, "force": 1})
	}
	_, err := p.target.Call(ctx, "Input.dispatchTouchEvent", map[string]any{
		"type": [...]string{"touchStart", "touchMove", "touchEnd"}[kind], "touchPoints": points,
	})
	return err
}

// lift releases the button or the finger where it is, also when ctx is over,
// so a page never keeps it down.
func (m *Manager) lift(ctx context.Context, p *page) error {
	if ctx.Err() != nil {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(context.Background(), timeoutShort)
		defer cancel()
	}
	m.mu.Lock()
	x, y := p.mouseX, p.mouseY
	m.mu.Unlock()
	return m.contact(ctx, p, contactUp, x, y)
}

// swipe scrolls a touch page by dx, dy with the finger, in as many strokes as
// the view needs, stopping before it lifts so the content is not thrown.
func (m *Manager) swipe(ctx context.Context, p *page, dx, dy float64) error {
	var vp [2]float64
	if err := evaluate(ctx, p.target, "[innerWidth, innerHeight]", &vp); err != nil {
		return err
	}
	strokes := max(1, int(math.Ceil(max(math.Abs(dx)/(vp[0]*0.6), math.Abs(dy)/(vp[1]*0.6)))))
	if strokes > maxMoveSteps {
		return errors.New(i18n.Text("browser.scroll_tactil_largo"))
	}
	sx, sy := dx/float64(strokes), dy/float64(strokes)
	for range strokes {
		fromX, fromY := vp[0]/2+sx/2, vp[1]/2+sy/2
		if err := m.drag(ctx, p, fromX, fromY, func() error {
			if err := m.glide(ctx, p, fromX-sx, fromY-sy, true, 0, ease); err != nil {
				return err
			}
			return pause(ctx, 120*time.Millisecond)
		}); err != nil {
			return err
		}
	}
	return nil
}

// drag presses at x, y, runs move with it held and always releases.
func (m *Manager) drag(ctx context.Context, p *page, x, y float64, move func() error) error {
	if err := m.glide(ctx, p, x, y, false, 0, ease); err != nil {
		return err
	}
	if err := m.contact(ctx, p, contactDown, x, y); err != nil {
		return err
	}
	err := move()
	return errors.Join(err, m.lift(ctx, p))
}

// glideDuration is how long a hand takes to cover a distance in pixels.
func glideDuration(distance float64) time.Duration {
	ms := 200 + 22*math.Sqrt(distance)
	return time.Duration(min(ms, 1100)) * time.Millisecond
}

// ease starts and brakes softly.
func ease(t float64) float64 { return t * t * (3 - 2*t) }

// throw starts softly and ends at full speed.
func throw(t float64) float64 { return t * math.Sqrt(t) }

// press clicks or taps at x, y, where the mouse already is, holding it long
// enough for the pressed state to be seen.
func (m *Manager) press(ctx context.Context, p *page, x, y float64, clicks int) error {
	m.mu.Lock()
	touch := p.touch
	m.mu.Unlock()
	if touch {
		for i := range clicks {
			if i > 0 {
				time.Sleep(mousePress)
			}
			if err := m.contact(ctx, p, contactDown, x, y); err != nil {
				return err
			}
			time.Sleep(mousePress)
			if err := m.lift(ctx, p); err != nil {
				return err
			}
		}
		return nil
	}
	m.clickPulse(ctx, p, x, y)
	for i := 1; i <= clicks; i++ {
		if err := mouse(ctx, p.target, "mousePressed", x, y, map[string]any{"clickCount": i}); err != nil {
			return err
		}
		time.Sleep(mousePress)
		if err := mouse(ctx, p.target, "mouseReleased", x, y, map[string]any{"clickCount": i}); err != nil {
			return err
		}
	}
	return nil
}

const (
	cursorArrow = `<svg width="22" height="22" viewBox="0 0 24 24" style="display:block;overflow:visible;margin:-3px 0 0 -3px;filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))"><path d="M5.5 3.2L19.4 8.9c1.1.45 1 2-.1 2.35L13.2 13.2 11.25 19.3c-.35 1.1-1.9 1.2-2.35.1L3.2 5.5C2.6 4.1 4.1 2.6 5.5 3.2z" fill="#5e6ad2" stroke="white" stroke-width="1.6" stroke-linejoin="round"/></svg>`
	cursorTouch = `<div style="width:36px;height:36px;margin:-18px 0 0 -18px;box-sizing:border-box;border-radius:50%;background:rgba(94,106,210,.35);border:2px solid #5e6ad2;box-shadow:0 0 0 1.5px rgba(255,255,255,.8),0 1px 4px rgba(0,0,0,.3)"></div>`
)

// drawCursor draws the agent's mouse, or its finger, at x, y, so whoever
// watches sees where the agent acts, in either engine.
func (m *Manager) drawCursor(ctx context.Context, p *page, x, y float64) {
	m.mu.Lock()
	recording, touch := p.recording, p.touch
	m.mu.Unlock()
	kind, look := "mouse", cursorArrow
	if touch {
		kind, look = "touch", cursorTouch
	}
	evaluate(ctx, p.target, fmt.Sprintf(`(() => {
  const id = "__dory_agent_cursor", kind = %q;
  let c = document.getElementById(id);
  if (!c) {
    c = document.createElement("div");
    c.id = id;
    c.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;will-change:transform";
    document.documentElement.appendChild(c);
  }
  if (c.dataset.kind !== kind) {
    c.dataset.kind = kind;
    c.innerHTML = %q;
  }
  c.style.transition = kind === "touch" ? "none" : "opacity .3s";
  c.style.opacity = "1";
  const x = %f, y = %f;
  c.style.transform = "translate(" + x + "px, " + y + "px)";
  window.__doryDrag?.move(x, y);
  clearTimeout(window.__doryCursor);
  if (!%t) {
    window.__doryCursor = setTimeout(() => { c.style.opacity = "0"; }, 4000);
  }
})()`, kind, look, x, y, recording), nil)
}

// hideTouch fades the finger out as it lifts.
func (m *Manager) hideTouch(ctx context.Context, p *page) {
	evaluate(ctx, p.target, `(() => { const c = document.getElementById("__dory_agent_cursor"); if (c) { c.style.transition = "opacity .25s"; c.style.opacity = "0"; } })()`, nil)
}

func pause(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}
