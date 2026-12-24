package browser

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/migueel15/dory/internal/i18n"
)

const (
	mouseFrame       = 16 * time.Millisecond
	mousePress       = 70 * time.Millisecond
	maxMoveSteps     = 50
	maxMovePause     = 5 * time.Second
	maxMoveDuration  = 5 * time.Second
	maxTargetChasing = 3
)

// MoveStep is one stop of a mouse path: a point or the element that Selector
// matches, how long to take to reach it, whether to click it and how long to
// stay. A zero Duration picks one from the distance.
type MoveStep struct {
	X, Y     float64
	Selector string
	Duration time.Duration
	Pause    time.Duration
	Click    bool
}

// MoveWithTarget takes the mouse through every step without lifting it, so
// the page gets the enter, move and leave events of all it crosses.
func (m *Manager) MoveWithTarget(ctx context.Context, threadID, tabID, target string, steps []MoveStep) error {
	if len(steps) == 0 || len(steps) > maxMoveSteps {
		return fmt.Errorf(i18n.Text("browser.move_pasos"), maxMoveSteps)
	}
	for _, s := range steps {
		if s.Duration < 0 || s.Duration > maxMoveDuration || s.Pause < 0 || s.Pause > maxMovePause {
			return errors.New(i18n.Text("browser.move_tiempos"))
		}
	}
	for i, s := range steps {
		// Resolved on every step: the user may take the control midway.
		p, err := m.resolvePage(ctx, threadID, tabID, target, true)
		if err == nil {
			tabID = p.tab
			var x, y float64
			if x, y, err = m.glideTo(ctx, p, s.X, s.Y, s.Selector, s.Duration); err == nil && s.Click {
				err = m.press(ctx, p, x, y, 1)
			}
		}
		if err == nil {
			err = pause(ctx, s.Pause)
		}
		if err != nil {
			return fmt.Errorf(i18n.Text("browser.move_paso"), i+1, err)
		}
	}
	return nil
}

// glideTo moves the mouse to x, y or to the element that selector matches,
// following it when what the mouse crosses on its way moves it. It returns
// where the mouse ended.
func (m *Manager) glideTo(ctx context.Context, p *page, x, y float64, selector string, d time.Duration) (float64, float64, error) {
	if selector == "" {
		return x, y, m.glide(ctx, p, x, y, 0, d)
	}
	x, y, err := center(ctx, p.target, selector)
	if err != nil {
		return x, y, err
	}
	for i := 0; ; i++ {
		if err := m.glide(ctx, p, x, y, 0, d); err != nil || i == maxTargetChasing {
			return x, y, err
		}
		nx, ny, err := center(ctx, p.target, selector)
		if err != nil {
			return x, y, err
		}
		if math.Hypot(nx-x, ny-y) < 2 {
			return x, y, nil
		}
		x, y, d = nx, ny, 0
	}
}

// glide moves the mouse from where it is to x, y in a straight line, starting
// and braking softly. Every point is a real mouse event and the drawn cursor
// follows it. buttons is 1 while the left button is held.
func (m *Manager) glide(ctx context.Context, p *page, x, y float64, buttons int, d time.Duration) error {
	for _, c := range m.clients(p.thread) {
		c.send(map[string]any{"t": "agent", "tab": p.tab, "x": x, "y": y})
	}
	m.mu.Lock()
	fromX, fromY, placed := p.mouseX, p.mouseY, p.mousePlaced
	m.mu.Unlock()
	var vp [2]float64
	if evaluate(ctx, p.target, "[innerWidth, innerHeight]", &vp) == nil && vp[0] > 0 && vp[1] > 0 {
		if !placed {
			// The first time it comes in from the bottom edge.
			fromX, fromY = vp[0]/2, vp[1]-1
		}
		fromX, fromY = min(fromX, vp[0]-1), min(fromY, vp[1]-1)
	} else if !placed {
		fromX, fromY = x, y
	}
	distance := math.Hypot(x-fromX, y-fromY)
	if d <= 0 {
		d = glideDuration(distance)
	}
	steps := max(1, int(d/mouseFrame))
	if distance < 1 {
		steps = 1
	}
	start := time.Now()
	for i := 1; i <= steps; i++ {
		f := ease(float64(i) / float64(steps))
		px, py := fromX+(x-fromX)*f, fromY+(y-fromY)*f
		if err := m.moveMouse(ctx, p, px, py, buttons); err != nil {
			return err
		}
		// A slow page delays the path; it never skips points of it.
		if err := pause(ctx, time.Until(start.Add(time.Duration(i)*mouseFrame))); err != nil {
			return err
		}
	}
	return nil
}

// glideDuration is how long a hand takes to cover a distance in pixels.
func glideDuration(distance float64) time.Duration {
	ms := 200 + 22*math.Sqrt(distance)
	return time.Duration(min(ms, 1100)) * time.Millisecond
}

func ease(t float64) float64 { return t * t * (3 - 2*t) }

func (m *Manager) moveMouse(ctx context.Context, p *page, x, y float64, buttons int) error {
	m.drawCursor(ctx, p, x, y)
	var err error
	if buttons == 0 {
		err = mouse(ctx, p.target, "mouseMoved", x, y, nil)
	} else {
		err = dragMouse(ctx, p.target, "mouseMoved", x, y, buttons)
	}
	if err == nil {
		m.mu.Lock()
		p.mouseX, p.mouseY, p.mousePlaced = x, y, true
		m.mu.Unlock()
	}
	return err
}

// press clicks at x, y, where the mouse already is, holding the button long
// enough for the pressed state to be seen.
func (m *Manager) press(ctx context.Context, p *page, x, y float64, clicks int) error {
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

// drawCursor draws the agent's mouse at x, y, so whoever watches sees where
// the agent acts, in either engine.
func (m *Manager) drawCursor(ctx context.Context, p *page, x, y float64) {
	m.mu.Lock()
	recording := p.recording
	m.mu.Unlock()
	evaluate(ctx, p.target, fmt.Sprintf(`(() => {
  const id = "__dory_agent_cursor";
  let c = document.getElementById(id);
  if (!c) {
    c = document.createElement("div");
    c.id = id;
    c.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;will-change:transform";
    c.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" style="display:block;overflow:visible;margin:-3px 0 0 -3px;filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))"><path d="M5.5 3.2L19.4 8.9c1.1.45 1 2-.1 2.35L13.2 13.2 11.25 19.3c-.35 1.1-1.9 1.2-2.35.1L3.2 5.5C2.6 4.1 4.1 2.6 5.5 3.2z" fill="#5e6ad2" stroke="white" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.documentElement.appendChild(c);
  }
  c.style.transition = "opacity .3s";
  c.style.opacity = "1";
  c.style.transform = "translate(%fpx, %fpx)";
  clearTimeout(window.__doryCursor);
  if (!%t) {
    window.__doryCursor = setTimeout(() => { c.style.opacity = "0"; }, 4000);
  }
})()`, x, y, recording), nil)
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
