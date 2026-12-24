package browser

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/migueel15/dory/internal/i18n"
)

const (
	typeInterval    = 45 * time.Millisecond
	maxTypeInterval = time.Second
	maxTypeRunes    = 2000
	maxActStart     = time.Minute
)

// KeyStep is one step of the keyboard: Text typed key by key, every Interval,
// or a Key with its modifiers, such as "Enter" or "Control+a". Down keeps a
// single key pressed until a later step with Up, also for the mouse: holding
// Shift makes its clicks shift clicks. At, After, WaitFor and Pause work as in
// MoveStep; a step can have only those.
type KeyStep struct {
	Text     string
	Interval time.Duration
	Key      string
	Down, Up bool
	Pause    time.Duration
	WaitFor  *MoveWait
	At       time.Duration
	After    int
}

// ActResult has the timings of every step of both lanes.
type ActResult struct {
	Mouse    []MoveTiming `json:"mouse,omitempty"`
	Keyboard []MoveTiming `json:"keyboard,omitempty"`
}

func checkKeys(steps []KeyStep) error {
	if len(steps) > maxMoveSteps {
		return fmt.Errorf(i18n.Text("browser.move_pasos"), maxMoveSteps)
	}
	held := map[string]bool{}
	for i, s := range steps {
		if s.Pause < 0 || s.Pause > maxMovePause || s.Interval < 0 || s.Interval > maxTypeInterval || s.At < 0 || s.At > maxActStart {
			return errors.New(i18n.Text("browser.move_tiempos"))
		}
		if s.WaitFor != nil && !s.WaitFor.valid() {
			return fmt.Errorf(i18n.Text("browser.move_espera"), i+1)
		}
		single := s.Key != "" && (len([]rune(s.Key)) == 1 || !strings.Contains(s.Key, "+"))
		if s.Text != "" && s.Key != "" || len([]rune(s.Text)) > maxTypeRunes || s.Down && s.Up ||
			(s.Down || s.Up) && !single || s.Down && held[s.Key] || s.Up && !held[s.Key] {
			return fmt.Errorf(i18n.Text("browser.act_tecla"), i+1, maxTypeRunes)
		}
		if s.Key != "" {
			key, mods := parseCombo(s.Key)
			if _, err := keyEvent(key, mods); err != nil {
				return err
			}
		}
		if s.Down {
			held[s.Key] = true
		} else if s.Up {
			delete(held, s.Key)
		}
	}
	if len(held) > 0 {
		return errors.New(i18n.Text("browser.move_sin_soltar"))
	}
	return nil
}

// checkOrder rejects After steps that do not exist or that wait for each other.
func checkOrder(mouse []MoveStep, keys []KeyStep) error {
	for i, j := 0, 0; i < len(mouse) || j < len(keys); {
		switch {
		case i < len(mouse) && mouse[i].After >= 0 && mouse[i].After <= j:
			i++
		case j < len(keys) && keys[j].After >= 0 && keys[j].After <= i:
			j++
		default:
			return errors.New(i18n.Text("browser.act_orden"))
		}
	}
	return nil
}

// MoveWithTarget runs a path of the mouse alone.
func (m *Manager) MoveWithTarget(ctx context.Context, threadID, tabID, target string, steps []MoveStep) ([]MoveTiming, error) {
	res, err := m.ActWithTarget(ctx, threadID, tabID, target, steps, nil)
	return res.Mouse, err
}

// ActWithTarget runs the steps of the mouse and of the keyboard at the same
// time, as two hands. When one fails the other stops, and nothing stays
// pressed. On a touch page the mouse is a finger, which the page only notices
// while it presses.
func (m *Manager) ActWithTarget(ctx context.Context, threadID, tabID, target string, mouse []MoveStep, keys []KeyStep) (ActResult, error) {
	if len(mouse)+len(keys) == 0 {
		return ActResult{}, fmt.Errorf(i18n.Text("browser.move_pasos"), maxMoveSteps)
	}
	if err := checkSteps(mouse); err != nil {
		return ActResult{}, err
	}
	if err := checkKeys(keys); err != nil {
		return ActResult{}, err
	}
	if err := checkOrder(mouse, keys); err != nil {
		return ActResult{}, err
	}
	p, err := m.resolvePage(ctx, threadID, tabID, target, true)
	if err != nil {
		return ActResult{}, err
	}
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	a := &act{
		m: m, page: p, start: time.Now(),
		// Resolved again on every step: the user may take the control midway.
		resolve: func() (*page, error) {
			now, err := m.resolvePage(ctx, threadID, p.tab, target, true)
			if err == nil && now != p {
				err = errors.New(i18n.Text("browser.move_pagina_cambiada"))
			}
			return now, err
		},
		mouseDone: make([]chan struct{}, len(mouse)), keysDone: make([]chan struct{}, len(keys)),
	}
	for _, lane := range [][]chan struct{}{a.mouseDone, a.keysDone} {
		for i := range lane {
			lane[i] = make(chan struct{})
		}
	}
	var res ActResult
	var wg sync.WaitGroup
	wg.Go(func() {
		var err error
		if res.Mouse, err = a.runMouse(ctx, mouse); err != nil {
			cancel(err)
		}
	})
	wg.Go(func() {
		var err error
		if res.Keyboard, err = a.runKeys(ctx, keys); err != nil {
			cancel(err)
		}
	})
	wg.Wait()
	if ctx.Err() != nil {
		return ActResult{}, context.Cause(ctx)
	}
	return res, nil
}

// act is one run of both lanes over a page.
type act struct {
	m                   *Manager
	page                *page
	start               time.Time
	resolve             func() (*page, error)
	mouseDone, keysDone []chan struct{}
}

// begin waits until a step may start: At from the start of the run, and the
// end of step after of the other lane.
func (a *act) begin(ctx context.Context, at time.Duration, after int, other []chan struct{}, held bool) error {
	if err := a.m.hold(ctx, a.page, time.Until(a.start.Add(at)), held); err != nil {
		return err
	}
	if after == 0 {
		return nil
	}
	for {
		select {
		case <-other[after-1]:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		default:
		}
		if err := a.m.hold(ctx, a.page, holdBeat/2, held); err != nil {
			return err
		}
	}
}

// around runs do between the listening, the wait and the pause of a step.
func (a *act) around(ctx context.Context, w *MoveWait, stay time.Duration, timing *MoveTiming, do func() (held bool, err error)) error {
	p, err := a.resolve()
	if err != nil {
		return err
	}
	if w != nil && w.Expression != "" && !p.internal {
		return fmt.Errorf(i18n.Text("browser.solo_paginas_internas"), "wait_for expression")
	}
	seen := 0
	if w != nil && w.Event != "" {
		if seen, err = w.listen(ctx, p); err != nil {
			return err
		}
	}
	held, err := do()
	if err != nil {
		return err
	}
	if w != nil {
		from := time.Now()
		if err := a.m.waitFor(ctx, p, w, seen, held); err != nil {
			return err
		}
		timing.WaitedMS = time.Since(from).Milliseconds()
	}
	if err := a.m.hold(ctx, p, stay, held); err != nil {
		return err
	}
	timing.EndedMS = time.Since(a.start).Milliseconds()
	return nil
}

func (a *act) runMouse(ctx context.Context, steps []MoveStep) ([]MoveTiming, error) {
	held := false
	defer func() {
		if held {
			// Dropping halfway could act on the page: cancel a native drag.
			cctx, cancel := context.WithTimeout(context.Background(), timeoutShort)
			defer cancel()
			a.page.target.Call(cctx, "Input.cancelDragging", nil)
			_ = a.m.lift(cctx, a.page)
		}
	}()
	var timings []MoveTiming
	for i, s := range steps {
		timing := MoveTiming{Step: i + 1}
		err := a.begin(ctx, s.At, s.After, a.keysDone, held)
		if err == nil {
			err = a.around(ctx, s.WaitFor, s.Pause, &timing, func() (bool, error) {
				err := a.m.step(ctx, a.page, s, held)
				if err == nil {
					held = (held || s.Press) && !s.Release
				}
				return held, err
			})
		}
		if err != nil {
			return nil, fmt.Errorf(i18n.Text("browser.move_paso"), i+1, "mouse", err)
		}
		timings = append(timings, timing)
		close(a.mouseDone[i])
	}
	return timings, nil
}

func (a *act) runKeys(ctx context.Context, steps []KeyStep) ([]MoveTiming, error) {
	held := map[string]bool{}
	defer func() {
		cctx, cancel := context.WithTimeout(context.Background(), timeoutShort)
		defer cancel()
		for key := range held {
			_ = a.page.key(cctx, key, 0, "keyUp")
		}
	}()
	var timings []MoveTiming
	for i, s := range steps {
		timing := MoveTiming{Step: i + 1}
		err := a.begin(ctx, s.At, s.After, a.mouseDone, false)
		if err == nil {
			err = a.around(ctx, s.WaitFor, s.Pause, &timing, func() (bool, error) {
				key, mods := parseCombo(s.Key)
				switch {
				case s.Text != "":
					return false, a.page.typeText(ctx, s.Text, s.Interval)
				case s.Down:
					held[key] = true
					return false, a.page.key(ctx, key, mods, "keyDown")
				case s.Up:
					delete(held, key)
					return false, a.page.key(ctx, key, mods, "keyUp")
				case s.Key != "":
					return false, a.page.stroke(ctx, key, mods)
				}
				return false, nil
			})
		}
		if err != nil {
			return nil, fmt.Errorf(i18n.Text("browser.move_paso"), i+1, "keyboard", err)
		}
		timings = append(timings, timing)
		close(a.keysDone[i])
	}
	return timings, nil
}
