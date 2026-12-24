package browser

import (
	"context"
	"fmt"
	"maps"
	"strings"
	"time"
	"unicode"
)

type keyCode struct {
	code string
	num  int
}

var keys = map[string]keyCode{
	"Enter": {"Enter", 13}, "Tab": {"Tab", 9}, "Escape": {"Escape", 27}, "Backspace": {"Backspace", 8}, "Delete": {"Delete", 46},
	"ArrowUp": {"ArrowUp", 38}, "ArrowDown": {"ArrowDown", 40}, "ArrowLeft": {"ArrowLeft", 37}, "ArrowRight": {"ArrowRight", 39},
	"Home": {"Home", 36}, "End": {"End", 35}, "PageUp": {"PageUp", 33}, "PageDown": {"PageDown", 34}, " ": {"Space", 32},
	"Shift": {"ShiftLeft", 16}, "Control": {"ControlLeft", 17}, "Alt": {"AltLeft", 18}, "Meta": {"MetaLeft", 91},
	"F1": {"F1", 112}, "F2": {"F2", 113}, "F3": {"F3", 114}, "F4": {"F4", 115}, "F5": {"F5", 116}, "F6": {"F6", 117},
	"F7": {"F7", 118}, "F8": {"F8", 119}, "F9": {"F9", 120}, "F10": {"F10", 121}, "F11": {"F11", 122}, "F12": {"F12", 123},
}

// The modifier bits of the DevTools input events.
const (
	modAlt = 1 << iota
	modControl
	modMeta
	modShift
)

var modifierBits = map[string]int{"Alt": modAlt, "Control": modControl, "Meta": modMeta, "Shift": modShift}

// parseCombo splits "Control+Shift+a" into its key and its modifiers.
func parseCombo(combo string) (string, int) {
	parts := strings.Split(combo, "+")
	key := parts[len(parts)-1]
	if key == "" && strings.HasSuffix(combo, "+") {
		key = "+"
	}
	mods := 0
	for _, mod := range parts[:len(parts)-1] {
		switch strings.ToLower(mod) {
		case "alt":
			mods |= modAlt
		case "ctrl", "control":
			mods |= modControl
		case "meta", "cmd", "command":
			mods |= modMeta
		case "shift":
			mods |= modShift
		}
	}
	switch strings.ToLower(key) {
	case "space":
		key = " "
	case "ctrl":
		key = "Control"
	case "cmd", "command":
		key = "Meta"
	}
	return key, mods
}

// keyEvent is the keyDown event of a key; its text is what it writes.
func keyEvent(key string, mods int) (map[string]any, error) {
	ev := map[string]any{"type": "keyDown", "key": key, "modifiers": mods}
	if k, ok := keys[key]; ok {
		ev["code"], ev["windowsVirtualKeyCode"] = k.code, k.num
		if key == "Enter" {
			ev["text"] = "\r"
		} else if key == " " {
			ev["text"] = " "
		}
		return ev, nil
	}
	runes := []rune(key)
	if len(runes) != 1 {
		return nil, fmt.Errorf("tecla desconocida %q", key)
	}
	r := runes[0]
	if mods&modShift != 0 {
		r = unicode.ToUpper(r)
		key = string(r)
		ev["key"] = key
	}
	// Only letters and digits share their character code with their key: the
	// code of "." is the Delete key.
	switch up := unicode.ToUpper(r); {
	case up >= 'A' && up <= 'Z':
		ev["code"], ev["windowsVirtualKeyCode"] = "Key"+string(up), int(up)
	case r >= '0' && r <= '9':
		ev["code"], ev["windowsVirtualKeyCode"] = "Digit"+key, int(r)
	}
	if mods&(modControl|modMeta|modAlt) == 0 {
		ev["text"] = key
	}
	return ev, nil
}

// key sends a keyDown or keyUp, with the modifiers held on the page too, and
// remembers the modifiers it holds or lets go.
func (p *page) key(ctx context.Context, key string, mods int, kind string) error {
	bit := int32(modifierBits[key])
	if bit != 0 && kind == "keyDown" {
		p.mods.Or(bit)
	} else if bit != 0 {
		p.mods.And(^bit)
	}
	ev, err := keyEvent(key, mods|int(p.mods.Load()))
	if err != nil {
		return err
	}
	if kind == "keyUp" {
		ev = maps.Clone(ev)
		ev["type"] = kind
		delete(ev, "text")
	}
	_, err = p.target.Call(ctx, "Input.dispatchKeyEvent", ev)
	return err
}

func (p *page) stroke(ctx context.Context, key string, mods int) error {
	if err := p.key(ctx, key, mods, "keyDown"); err != nil {
		return err
	}
	return p.key(ctx, key, mods, "keyUp")
}

// typeText presses the key of every character, one each interval.
func (p *page) typeText(ctx context.Context, text string, interval time.Duration) error {
	if interval <= 0 {
		interval = typeInterval
	}
	start := time.Now()
	for i, r := range []rune(strings.ReplaceAll(text, "\r\n", "\n")) {
		var err error
		switch {
		case r == '\n':
			err = p.stroke(ctx, "Enter", 0)
		case r == '\t':
			err = p.stroke(ctx, "Tab", 0)
		case r > 0xFFFF:
			// No key writes an emoji.
			_, err = p.target.Call(ctx, "Input.insertText", map[string]string{"text": string(r)})
		case unicode.IsUpper(r):
			err = p.stroke(ctx, string(r), modShift)
		default:
			err = p.stroke(ctx, string(r), 0)
		}
		if err != nil {
			return err
		}
		if err := pause(ctx, time.Until(start.Add(time.Duration(i+1)*interval))); err != nil {
			return err
		}
	}
	return nil
}
