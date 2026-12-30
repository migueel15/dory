package browser

import (
	"strings"
	"testing"
	"time"
)

func TestActMouseAndKeyboardTogether(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	tab := openInternalTestPage(t, m, ctx, "act", `<!doctype html>
<style>body{margin:0;height:4000px}#t{position:absolute;left:20px;top:20px;width:400px;height:100px}#b{position:absolute;left:20px;top:300px;width:200px;height:80px}</style>
<textarea id="t"></textarea><button id="b">b</button>
<script>
window.log = []; window.during = 0;
t.addEventListener("input", () => window.typing = performance.now());
addEventListener("mousemove", () => { if (performance.now() - (window.typing || -1e9) < 60) window.during++; });
for (const k of ["click", "dblclick", "contextmenu"]) b.addEventListener(k, e => { e.preventDefault(); log.push(k + (e.shiftKey ? "+shift" : "")); });
addEventListener("keydown", e => { if (e.key === "Escape") log.push("escape"); });
</script>`)
	text := "Hola, ñandú: 1.5 - (a & b)'s #1 😀"
	res, err := m.ActWithTarget(ctx, "act", tab.ID, TargetInternal,
		[]MoveStep{
			{Selector: "#t", Click: true},
			{X: 800, Y: 200, Duration: time.Second},
			{Selector: "#b", Click: true, After: 2},
			{Click: true, Button: "right", After: 3},
			{Click: true, Double: true},
			{X: 600, Y: 400, ScrollY: 500, WaitFor: &MoveWait{Expression: "scrollY > 490"}},
		},
		[]KeyStep{
			{Text: text, After: 1},
			{Key: "Shift", Down: true},
			{Key: "Shift", Up: true, After: 3},
			{Key: "Escape", After: 5},
		})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Mouse) != 6 || len(res.Keyboard) != 4 {
		t.Fatalf("result = %+v", res)
	}
	var value string
	evalJSON(t, ctx, m, "act", tab.ID, "t.value", &value)
	if value != text {
		t.Fatalf("typed %q, want %q", value, text)
	}
	var during int
	evalJSON(t, ctx, m, "act", tab.ID, "window.during", &during)
	if during < 10 {
		t.Fatalf("mouse moves while typing = %d, want both at once", during)
	}
	var log []string
	evalJSON(t, ctx, m, "act", tab.ID, "window.log", &log)
	if got := strings.Join(log, ","); got != "click+shift,contextmenu,click,click,dblclick,escape" {
		t.Fatalf("log = %s", got)
	}
}

// Serial: it expects the mouse to be pressed within a second, which a loaded
// runner does not always manage with other Chromiums running.
func TestActStopsBothLanes(t *testing.T) {
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	tab := openInternalTestPage(t, m, ctx, "stop", `<!doctype html><input id="i" autofocus>
<script>window.log = []; addEventListener("keyup", e => log.push("up " + e.key)); addEventListener("mouseup", () => log.push("mouseup"));</script>`)
	start := time.Now()
	_, err := m.ActWithTarget(ctx, "stop", tab.ID, TargetInternal,
		[]MoveStep{{X: 300, Y: 300, Press: true, Pause: 5 * time.Second}, {Release: true}},
		[]KeyStep{{Key: "Shift", Down: true}, {At: 800 * time.Millisecond, WaitFor: &MoveWait{Selector: "#never", Timeout: 200 * time.Millisecond}}, {Key: "Shift", Up: true}})
	if err == nil || !strings.Contains(err.Error(), "paso 2 de keyboard") {
		t.Fatalf("error = %v", err)
	}
	if took := time.Since(start); took > 3*time.Second {
		t.Fatalf("the mouse went on for %v", took)
	}
	var log []string
	evalJSON(t, ctx, m, "stop", tab.ID, "window.log.sort()", &log)
	if strings.Join(log, ",") != "mouseup,up Shift" {
		t.Fatalf("log = %v", log)
	}
	for _, bad := range []struct {
		mouse []MoveStep
		keys  []KeyStep
	}{
		{},
		{mouse: []MoveStep{{X: 1, After: 1}}},
		{mouse: []MoveStep{{X: 1, After: 1}}, keys: []KeyStep{{Text: "a", After: 1}}},
		{mouse: []MoveStep{{X: 1, Double: true}}},
		{keys: []KeyStep{{Key: "Shift", Down: true}}},
		{keys: []KeyStep{{Key: "a", Text: "b"}}},
		{keys: []KeyStep{{Key: "Nope"}}},
	} {
		if _, err := m.ActWithTarget(ctx, "stop", tab.ID, TargetInternal, bad.mouse, bad.keys); err == nil {
			t.Fatalf("%+v must fail", bad)
		}
	}
}
