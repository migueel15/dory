package browser

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func dataURL(html string) string {
	return "data:text/html;base64," + base64.StdEncoding.EncodeToString([]byte(html))
}

func openInternalTestPage(t *testing.T, m *Manager, ctx context.Context, thread, html string) Tab {
	t.Helper()
	tab, err := m.OpenWithOptions(ctx, thread, OpenOptions{
		URL:    dataURL(html),
		Hidden: true,
		Target: TargetInternal,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = m.Close(context.Background(), thread, tab.ID)
	})
	return tab
}

func evalJSON(t *testing.T, ctx context.Context, m *Manager, thread, tabID, expr string, out any) {
	t.Helper()
	res, err := m.EvalWithTarget(ctx, thread, tabID, TargetInternal, expr)
	if err != nil {
		t.Fatalf("eval %q: %v", expr, err)
	}
	if err := json.Unmarshal(res.Result, out); err != nil {
		t.Fatalf("eval %q returned %s: %v", expr, res.Result, err)
	}
}

func stringPtr(s string) *string { return &s }

func abs(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}

func TestHoverDragSelectWaitUploadEval(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 90*time.Second)

	t.Run("hover reveals menu", func(t *testing.T) {
		tab := openInternalTestPage(t, m, ctx, "hover", `<!doctype html>
<style>#menu{display:none;width:100px;height:30px;background:#ddd}</style>
<button id="btn" style="width:120px;height:40px">Hover</button>
<div id="menu">Menu</div>
<script>
document.getElementById("btn").addEventListener("mouseenter", () => {
  document.getElementById("menu").style.display = "block";
});
</script>`)
		if err := m.HoverWithTarget(ctx, "hover", tab.ID, TargetInternal, 0, 0, "#btn"); err != nil {
			t.Fatal(err)
		}
		if err := m.WaitWithTarget(ctx, "hover", tab.ID, TargetInternal, "#menu", "", false, 2*time.Second); err != nil {
			t.Fatalf("menu did not appear after hover: %v", err)
		}
	})

	t.Run("drag fires pointer events with button held", func(t *testing.T) {
		tab := openInternalTestPage(t, m, ctx, "drag", `<!doctype html>
<div id="from" style="position:absolute;left:60px;top:60px;width:40px;height:40px;background:#c00"></div>
<div id="to" style="position:absolute;left:360px;top:200px;width:40px;height:40px;background:#00c"></div>
<script>
window.drag = {down: 0, up: 0, moves: 0, buttons: 0};
document.addEventListener("pointerdown", e => {
  if (e.target.id === "from") window.drag.down++;
});
document.addEventListener("pointermove", e => {
  if (window.drag.down > window.drag.up) {
    window.drag.moves++;
    window.drag.buttons = e.buttons;
  }
});
document.addEventListener("pointerup", e => { window.drag.up++; });
</script>`)
		if err := m.DragWithTarget(ctx, "drag", tab.ID, TargetInternal, 0, 0, 0, 0, "#from", "#to"); err != nil {
			t.Fatal(err)
		}
		var events struct {
			Down    int `json:"down"`
			Up      int `json:"up"`
			Moves   int `json:"moves"`
			Buttons int `json:"buttons"`
		}
		evalJSON(t, ctx, m, "drag", tab.ID, "window.drag", &events)
		if events.Down != 1 || events.Up != 1 || events.Moves == 0 || events.Buttons != 1 {
			t.Fatalf("drag pointer events = %+v, want one down and up with moves holding button", events)
		}
	})

	t.Run("drag fires HTML5 drag and drop events", func(t *testing.T) {
		tab := openInternalTestPage(t, m, ctx, "html5drag", `<!doctype html>
<div id="drag" draggable="true" style="position:absolute;left:60px;top:60px;width:60px;height:60px;background:#c00">card</div>
<div id="drop" style="position:absolute;left:360px;top:200px;width:100px;height:100px;background:#0c0">drop</div>
<button id="after" style="position:absolute;left:60px;top:320px;width:80px;height:30px" onclick="this.textContent='clicked'">click</button>
<script>
window.events = [];
window.dropped = "";
const drag = document.getElementById("drag");
const zone = document.getElementById("drop");
drag.addEventListener("dragstart", e => {
  window.events.push("dragstart");
  e.dataTransfer.setData("text/plain", "tarjeta-42");
  e.dataTransfer.effectAllowed = "move";
});
zone.addEventListener("dragover", e => {
  e.preventDefault();
  if (!window.events.includes("dragover")) window.events.push("dragover");
  e.dataTransfer.dropEffect = "move";
});
zone.addEventListener("drop", e => {
  e.preventDefault();
  window.events.push("drop");
  window.dropped = e.dataTransfer.getData("text/plain");
});
drag.addEventListener("dragend", () => { window.events.push("dragend"); });
</script>`)
		if err := m.DragWithTarget(ctx, "html5drag", tab.ID, TargetInternal, 0, 0, 0, 0, "#drag", "#drop"); err != nil {
			t.Fatal(err)
		}
		// Let the restored transition play out so the cursor must stay at the destination.
		time.Sleep(350 * time.Millisecond)
		var got struct {
			Events  []string `json:"events"`
			Dropped string   `json:"dropped"`
			Cursor  struct {
				Left       float64 `json:"left"`
				Top        float64 `json:"top"`
				TargetX    float64 `json:"targetX"`
				TargetY    float64 `json:"targetY"`
				Transition string  `json:"transition"`
			} `json:"cursor"`
		}
		evalJSON(t, ctx, m, "html5drag", tab.ID, `(() => {
  const c = document.getElementById("__dory_agent_cursor");
  const cr = c.getBoundingClientRect();
  const tr = document.getElementById("drop").getBoundingClientRect();
  return {
    events: window.events,
    dropped: window.dropped,
    cursor: {
      left: cr.left, top: cr.top,
      targetX: tr.left + tr.width / 2, targetY: tr.top + tr.height / 2,
      transition: c.style.transition
    }
  };
})()`, &got)
		order := strings.Join(got.Events, ",")
		want := "dragstart,dragover,drop,dragend"
		if order != want {
			t.Fatalf("HTML5 drag events = %q, want %q", order, want)
		}
		if got.Dropped != "tarjeta-42" {
			t.Fatalf("drop dataTransfer = %q, want tarjeta-42", got.Dropped)
		}
		if abs(got.Cursor.Left-got.Cursor.TargetX) > 2 || abs(got.Cursor.Top-got.Cursor.TargetY) > 2 {
			t.Fatalf("agent cursor at (%v,%v), want destination (%v,%v)", got.Cursor.Left, got.Cursor.Top, got.Cursor.TargetX, got.Cursor.TargetY)
		}
		if !strings.Contains(got.Cursor.Transition, "0.3s") && !strings.Contains(got.Cursor.Transition, ".3s") {
			t.Fatalf("agent cursor transition after drag = %q, want normal transition restored", got.Cursor.Transition)
		}
		if err := m.ClickWithTarget(ctx, "html5drag", tab.ID, TargetInternal, 0, 0, "#after", false); err != nil {
			t.Fatalf("click after drag: %v", err)
		}
		var text string
		evalJSON(t, ctx, m, "html5drag", tab.ID, `document.getElementById("after").textContent`, &text)
		if text != "clicked" {
			t.Fatalf("click after drag did not work: button text = %q", text)
		}
	})

	t.Run("HTML5 drag works in a shared tab", func(t *testing.T) {
		html := `<!doctype html>
<div id="drag" draggable="true" style="position:absolute;left:60px;top:60px;width:60px;height:60px;background:#c00">card</div>
<div id="drop" style="position:absolute;left:360px;top:200px;width:100px;height:100px;background:#0c0">drop</div>
<script>
window.events = [];
window.dropped = "";
const drag = document.getElementById("drag");
const zone = document.getElementById("drop");
drag.addEventListener("dragstart", e => {
  window.events.push("dragstart");
  e.dataTransfer.setData("text/plain", "compartida");
});
zone.addEventListener("dragover", e => {
  e.preventDefault();
  if (!window.events.includes("dragover")) window.events.push("dragover");
});
zone.addEventListener("drop", e => {
  e.preventDefault();
  window.events.push("drop");
  window.dropped = e.dataTransfer.getData("text/plain");
});
drag.addEventListener("dragend", () => {
  window.events.push("dragend");
  document.title = window.events.join(",") + ":" + window.dropped;
});
</script>`
		tab, err := m.Open(ctx, "sharedhtml5", dataURL(html), false)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			_ = m.Close(context.Background(), "sharedhtml5", tab.ID)
		})
		if err := m.DragWithTarget(ctx, "sharedhtml5", tab.ID, TargetAuto, 0, 0, 0, 0, "#drag", "#drop"); err != nil {
			t.Fatal(err)
		}
		page, err := m.ReadWithTarget(ctx, "sharedhtml5", tab.ID, TargetAuto)
		if err != nil {
			t.Fatal(err)
		}
		if page.Title != "dragstart,dragover,drop,dragend:compartida" {
			t.Fatalf("shared HTML5 drag title = %q", page.Title)
		}
	})

	t.Run("select by value and label", func(t *testing.T) {
		tab := openInternalTestPage(t, m, ctx, "select", `<!doctype html>
<select id="sel">
  <option value="a">Alpha</option>
  <option value="b">Beta</option>
  <option value="c">Gamma</option>
</select>
<div id="not"></div>
<script>
window.selEvents = {input: 0, change: 0, last: ""};
document.addEventListener("input", e => {
  if (e.target.id === "sel") { window.selEvents.input++; window.selEvents.last = e.target.value; }
});
document.addEventListener("change", e => {
  if (e.target.id === "sel") { window.selEvents.change++; window.selEvents.last = e.target.value; }
});
</script>`)
		if err := m.SelectWithTarget(ctx, "select", tab.ID, TargetInternal, "#sel", stringPtr("b"), nil); err != nil {
			t.Fatal(err)
		}
		var state struct {
			Value  string `json:"value"`
			Events struct {
				Input  int    `json:"input"`
				Change int    `json:"change"`
				Last   string `json:"last"`
			} `json:"events"`
		}
		evalJSON(t, ctx, m, "select", tab.ID, `({value: document.getElementById("sel").value, events: window.selEvents})`, &state)
		if state.Value != "b" || state.Events.Input != 1 || state.Events.Change != 1 || state.Events.Last != "b" {
			t.Fatalf("after selecting by value = %+v", state)
		}
		if err := m.SelectWithTarget(ctx, "select", tab.ID, TargetInternal, "#sel", nil, stringPtr("Gamma")); err != nil {
			t.Fatal(err)
		}
		evalJSON(t, ctx, m, "select", tab.ID, `({value: document.getElementById("sel").value, events: window.selEvents})`, &state)
		if state.Value != "c" || state.Events.Input != 2 || state.Events.Change != 2 || state.Events.Last != "c" {
			t.Fatalf("after selecting by label = %+v", state)
		}
		err := m.SelectWithTarget(ctx, "select", tab.ID, TargetInternal, "#sel", nil, stringPtr("Nope"))
		if err == nil || !strings.Contains(err.Error(), "Alpha") || !strings.Contains(err.Error(), "Gamma") {
			t.Fatalf("missing option error = %v, want options listed", err)
		}
		err = m.SelectWithTarget(ctx, "select", tab.ID, TargetInternal, "#not", stringPtr("a"), nil)
		if err == nil || !strings.Contains(err.Error(), "<select>") {
			t.Fatalf("non-select error = %v, want a clear <select> error", err)
		}
	})

	t.Run("select error lists at most 20 options", func(t *testing.T) {
		options := ""
		for i := 1; i <= 30; i++ {
			options += fmt.Sprintf(`<option value="v%d">Option %d</option>`, i, i)
		}
		tab := openInternalTestPage(t, m, ctx, "selectmany", `<!doctype html><select id="sel">`+options+`</select>`)
		err := m.SelectWithTarget(ctx, "selectmany", tab.ID, TargetInternal, "#sel", stringPtr("missing"), nil)
		if err == nil || !strings.Contains(err.Error(), "Option 1") || strings.Contains(err.Error(), "Option 30") {
			t.Fatalf("many options error = %v, want at most the first 20", err)
		}
	})

	t.Run("wait visible, text, gone and timeout", func(t *testing.T) {
		tab := openInternalTestPage(t, m, ctx, "wait", `<!doctype html>
<div id="late" style="display:none">Listo</div>
<script>
setTimeout(() => { document.getElementById("late").style.display = "block"; }, 200);
</script>`)
		if err := m.WaitWithTarget(ctx, "wait", tab.ID, TargetInternal, "#late", "", false, 2*time.Second); err != nil {
			t.Fatalf("wait selector: %v", err)
		}
		if err := m.WaitWithTarget(ctx, "wait", tab.ID, TargetInternal, "#late", "Listo", false, time.Second); err != nil {
			t.Fatalf("wait text in selector: %v", err)
		}
		if err := m.WaitWithTarget(ctx, "wait", tab.ID, TargetInternal, "", "Listo", false, time.Second); err != nil {
			t.Fatalf("wait text on page: %v", err)
		}
		if _, err := m.EvalWithTarget(ctx, "wait", tab.ID, TargetInternal, `setTimeout(() => document.getElementById("late").remove(), 150)`); err != nil {
			t.Fatal(err)
		}
		if err := m.WaitWithTarget(ctx, "wait", tab.ID, TargetInternal, "#late", "", true, 2*time.Second); err != nil {
			t.Fatalf("wait gone: %v", err)
		}
		if err := m.WaitWithTarget(ctx, "wait", tab.ID, TargetInternal, "#never", "", false, 250*time.Millisecond); err == nil || !strings.Contains(err.Error(), "#never") {
			t.Fatalf("wait timeout error = %v, want the selector in the error", err)
		}
	})

	t.Run("wait tolerates navigation", func(t *testing.T) {
		mux := http.NewServeMux()
		mux.HandleFunc("/start", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			fmt.Fprint(w, `<script>setTimeout(() => { location.href = "/second"; }, 200);</script>`)
		})
		mux.HandleFunc("/second", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			fmt.Fprint(w, `<div id="after">Después</div>`)
		})
		srv := httptest.NewServer(mux)
		defer srv.Close()
		tab, err := m.OpenWithOptions(ctx, "waitnav", OpenOptions{
			URL: srv.URL + "/start", Hidden: true, Target: TargetInternal,
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			_ = m.Close(context.Background(), "waitnav", tab.ID)
		})
		if err := m.WaitWithTarget(ctx, "waitnav", tab.ID, TargetInternal, "#after", "Después", false, 3*time.Second); err != nil {
			t.Fatalf("wait across navigation: %v", err)
		}
	})

	t.Run("upload inside thread folder", func(t *testing.T) {
		root := t.TempDir()
		file := filepath.Join(root, "sub", "hola.txt")
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte("hola"), 0o644); err != nil {
			t.Fatal(err)
		}
		tab := openInternalTestPage(t, m, ctx, "upload", `<!doctype html><input id="file" type="file">`)
		if err := m.UploadWithTarget(ctx, "upload", tab.ID, TargetAuto, root, "#file", []string{file}); err != nil {
			t.Fatalf("upload: %v", err)
		}
		var name string
		evalJSON(t, ctx, m, "upload", tab.ID, `document.getElementById("file").files[0].name`, &name)
		if name != "hola.txt" {
			t.Fatalf("uploaded file name = %q, want hola.txt", name)
		}
	})

	t.Run("upload rejects outside paths and escaping symlinks", func(t *testing.T) {
		root := t.TempDir()
		outside := t.TempDir()
		outsideFile := filepath.Join(outside, "secreto.txt")
		if err := os.WriteFile(outsideFile, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
		link := filepath.Join(root, "link.txt")
		if err := os.Symlink(outsideFile, link); err != nil {
			t.Fatal(err)
		}
		tab := openInternalTestPage(t, m, ctx, "uploadbad", `<!doctype html><input id="file" type="file">`)
		for _, path := range []string{outsideFile, link} {
			err := m.UploadWithTarget(ctx, "uploadbad", tab.ID, TargetInternal, root, "#file", []string{path})
			if err == nil || !strings.Contains(err.Error(), "carpeta") {
				t.Fatalf("upload %q error = %v, want rejected as outside the thread folder", path, err)
			}
		}
	})

	t.Run("eval awaits promises, reports exceptions and truncates", func(t *testing.T) {
		tab := openInternalTestPage(t, m, ctx, "eval", `<!doctype html><div id="root">ok</div>`)
		res, err := m.EvalWithTarget(ctx, "eval", tab.ID, TargetAuto, `new Promise(resolve => setTimeout(() => resolve({ok: true, n: 7}), 100))`)
		if err != nil {
			t.Fatalf("eval promise: %v", err)
		}
		var got struct {
			Ok bool `json:"ok"`
			N  int  `json:"n"`
		}
		if err := json.Unmarshal(res.Result, &got); err != nil || !got.Ok || got.N != 7 {
			t.Fatalf("eval promise result = %s, %v", res.Result, err)
		}
		if _, err := m.EvalWithTarget(ctx, "eval", tab.ID, TargetInternal, `(() => { throw new Error("boom"); })()`); err == nil || !strings.Contains(err.Error(), "boom") {
			t.Fatalf("eval exception error = %v, want the page exception", err)
		}
		res, err = m.EvalWithTarget(ctx, "eval", tab.ID, TargetInternal, `"x".repeat(30000)`)
		if err != nil {
			t.Fatalf("eval long string: %v", err)
		}
		if !res.Truncated {
			t.Fatal("long eval result must be marked truncated")
		}
		var cut string
		if err := json.Unmarshal(res.Result, &cut); err != nil || len([]rune(cut)) > maxEvalChars {
			t.Fatalf("truncated result has %d chars (%v), want at most %d", len([]rune(cut)), err, maxEvalChars)
		}
	})
}

func TestUploadAndEvalRejectSharedTabs(t *testing.T) {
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

	root := t.TempDir()
	file := filepath.Join(root, "f.txt")
	if err := os.WriteFile(file, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := m.UploadWithTarget(ctx, "th", tab.ID, TargetAuto, root, "#file", []string{file}); err == nil || !strings.Contains(err.Error(), "internas") {
		t.Fatalf("upload on shared tab = %v, want internal-only rejection", err)
	}
	if _, err := m.EvalWithTarget(ctx, "th", tab.ID, TargetAuto, "1+1"); err == nil || !strings.Contains(err.Error(), "internas") {
		t.Fatalf("eval on shared tab = %v, want internal-only rejection", err)
	}
	if n := stub.callsTo("DOM.getDocument") + stub.callsTo("Runtime.evaluate"); n != 0 {
		t.Fatalf("shared tab received %d CDP calls after rejection", n)
	}
}

func TestMoveCrossesElements(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	tab := openInternalTestPage(t, m, ctx, "move", `<!doctype html>
<style>body{margin:0}button{position:absolute;left:100px;width:200px;height:60px}</style>
<button id="a" style="top:100px">a</button>
<button id="b" style="top:200px">b</button>
<button id="c" style="top:300px">c</button>
<script>
window.log = []; window.moves = 0;
document.addEventListener("mousemove", () => window.moves++);
for (const b of document.querySelectorAll("button"))
  for (const k of ["mouseenter", "mouseleave", "click"])
    b.addEventListener(k, () => window.log.push(k + " " + b.id));
</script>`)
	var hovers bool
	evalJSON(t, ctx, m, "move", tab.ID, "matchMedia('(hover: hover) and (pointer: fine)').matches", &hovers)
	if !hovers {
		t.Fatal("pages must see a mouse, or they turn their hover styles off")
	}
	if _, err := m.MoveWithTarget(ctx, "move", tab.ID, TargetInternal, []MoveStep{{X: 200, Y: 20}}); err != nil {
		t.Fatal(err)
	}
	evalJSON(t, ctx, m, "move", tab.ID, "window.log = [], window.moves = 0", new(int))
	if _, err := m.MoveWithTarget(ctx, "move", tab.ID, TargetInternal, []MoveStep{
		{Selector: "#c", Click: true, Pause: 50 * time.Millisecond}, {X: 600, Y: 330},
	}); err != nil {
		t.Fatal(err)
	}
	var log []string
	evalJSON(t, ctx, m, "move", tab.ID, "window.log", &log)
	want := "mouseenter a,mouseleave a,mouseenter b,mouseleave b,mouseenter c,click c,mouseleave c"
	if got := strings.Join(log, ","); got != want {
		t.Fatalf("events = %s, want %s", got, want)
	}
	var moves int
	evalJSON(t, ctx, m, "move", tab.ID, "window.moves", &moves)
	if moves < 20 {
		t.Fatalf("moves = %d, want a continuous path", moves)
	}
	if _, err := m.MoveWithTarget(ctx, "move", tab.ID, TargetInternal, nil); err == nil {
		t.Fatal("an empty path must fail")
	}
}

func TestMoveHoldsAcrossSteps(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	tab := openInternalTestPage(t, m, ctx, "hold", `<!doctype html>
<style>body{margin:0}div{position:absolute;top:50px;width:100px;height:100px}</style>
<div id="a" style="left:0"></div><div id="b" style="left:200px"></div><div id="c" style="left:400px"></div>
<script>
window.log = [];
document.addEventListener("pointerdown", e => log.push("down " + e.target.id));
document.addEventListener("pointerup", e => log.push("up " + e.target.id));
b.addEventListener("pointerenter", e => log.push("enter b " + e.buttons));
</script>`)
	if _, err := m.MoveWithTarget(ctx, "hold", tab.ID, TargetInternal, []MoveStep{
		{Selector: "#a", Press: true}, {Selector: "#b", Pause: 50 * time.Millisecond}, {Selector: "#c"}, {Release: true},
	}); err != nil {
		t.Fatal(err)
	}
	var log []string
	evalJSON(t, ctx, m, "hold", tab.ID, "window.log", &log)
	if got := strings.Join(log, ","); got != "down a,enter b 1,up c" {
		t.Fatalf("events = %s", got)
	}
	for _, steps := range [][]MoveStep{
		{{Selector: "#a", Press: true}},
		{{Selector: "#a", Release: true}},
		{{Selector: "#a", Press: true, Click: true}, {Release: true}},
	} {
		if _, err := m.MoveWithTarget(ctx, "hold", tab.ID, TargetInternal, steps); err == nil {
			t.Fatalf("steps %+v must fail", steps)
		}
	}
	// A path that fails midway lets go of the button.
	if _, err := m.MoveWithTarget(ctx, "hold", tab.ID, TargetInternal, []MoveStep{
		{Selector: "#a", Press: true}, {Selector: "#missing"}, {Release: true},
	}); err == nil {
		t.Fatal("a missing element must fail")
	}
	evalJSON(t, ctx, m, "hold", tab.ID, "window.log", &log)
	if last := log[len(log)-1]; last != "up a" {
		t.Fatalf("last event = %s, want up a", last)
	}
}

func TestTouchPage(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	tab := openInternalTestPage(t, m, ctx, "touch", `<!doctype html>
<meta name="viewport" content="width=device-width">
<style>body{margin:0;height:9000px}button{position:fixed;left:20px;top:20px;width:100px;height:60px}</style>
<button id="a">a</button>
<script>
window.log = [];
for (const k of ["pointerdown", "touchstart", "touchend", "click"])
  a.addEventListener(k, e => log.push(k + (e.pointerType ? " " + e.pointerType : "")));
</script>`)
	on, w, h := true, 412, 915
	if _, err := m.ResizeWithTarget(ctx, "touch", tab.ID, ResizeOptions{Target: TargetInternal, Width: &w, Height: &h, Touch: &on}); err != nil {
		t.Fatal(err)
	}
	media := "[matchMedia('(hover: none) and (pointer: coarse)').matches, matchMedia('(hover: hover) and (pointer: fine)').matches]"
	var touch [2]bool
	evalJSON(t, ctx, m, "touch", tab.ID, media, &touch)
	if touch != [2]bool{true, false} {
		t.Fatalf("touch page media = %v", touch)
	}
	if err := m.ClickWithTarget(ctx, "touch", tab.ID, TargetInternal, 0, 0, "#a", false); err != nil {
		t.Fatal(err)
	}
	var log []string
	evalJSON(t, ctx, m, "touch", tab.ID, "window.log", &log)
	if got := strings.Join(log, ","); got != "pointerdown touch,touchstart,touchend,click touch" {
		t.Fatalf("tap events = %s", got)
	}
	scrollY := func() (y float64) {
		evalJSON(t, ctx, m, "touch", tab.ID, "scrollY", &y)
		return y
	}
	if err := m.ScrollWithTarget(ctx, "touch", tab.ID, TargetInternal, 0, 0, 0, 800); err != nil {
		t.Fatal(err)
	}
	if y := scrollY(); y < 700 || y > 850 {
		t.Fatalf("scrollY after a swipe of 800 = %v", y)
	}
	before := scrollY()
	if _, err := m.MoveWithTarget(ctx, "touch", tab.ID, TargetInternal, []MoveStep{
		{X: 200, Y: 700, Press: true}, {X: 200, Y: 400, Duration: 200 * time.Millisecond, Release: true, Pause: time.Second},
	}); err != nil {
		t.Fatal(err)
	}
	if moved := scrollY() - before; moved < 350 {
		t.Fatalf("a thrown swipe of 300 moved %v, want inertia", moved)
	}
	// Swiping sideways must not go back in the history of the tab.
	other := dataURL(`<!doctype html><meta name="viewport" content="width=device-width"><p id="other">other</p>`)
	if _, err := m.NavigateWithTarget(ctx, "touch", tab.ID, TargetInternal, other); err != nil {
		t.Fatal(err)
	}
	if _, err := m.MoveWithTarget(ctx, "touch", tab.ID, TargetInternal, []MoveStep{
		{X: 40, Y: 400, Press: true}, {X: 380, Y: 400, Release: true, Pause: time.Second},
	}); err != nil {
		t.Fatal(err)
	}
	var still bool
	evalJSON(t, ctx, m, "touch", tab.ID, "!!document.getElementById('other')", &still)
	if !still {
		t.Fatal("a sideways swipe left the page")
	}
	if err := m.HoverWithTarget(ctx, "touch", tab.ID, TargetInternal, 0, 0, "#other"); err == nil {
		t.Fatal("a touch page has no hover")
	}
	off := false
	if _, err := m.ResizeWithTarget(ctx, "touch", tab.ID, ResizeOptions{Target: TargetInternal, Touch: &off}); err != nil {
		t.Fatal(err)
	}
	evalJSON(t, ctx, m, "touch", tab.ID, media, &touch)
	if touch != [2]bool{false, true} {
		t.Fatalf("mouse page media = %v", touch)
	}
}

func TestDragImageIsDrawn(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	tab := openInternalTestPage(t, m, ctx, "ghost", `<!doctype html>
<style>body{margin:0}div{position:absolute;top:50px;width:100px;height:60px}.card{background:rgb(1,2,3)}</style>
<div id="a" class="card" draggable="true" style="left:0">card</div>
<div id="b" class="card" draggable="true" style="left:150px">other</div>
<div id="drop" style="left:400px;height:200px"></div>
<script>
window.seen = [];
b.addEventListener("dragstart", e => { const g = document.createElement("p"); g.textContent = "custom"; document.body.append(g); e.dataTransfer.setDragImage(g, 5, 5); setTimeout(() => g.remove()); });
drop.addEventListener("dragover", e => {
  e.preventDefault();
  const host = document.getElementById("__dory_drag_image"), image = host?.shadowRoot.firstElementChild;
  window.last = image ? [image.textContent, getComputedStyle(image).backgroundColor, Math.round(e.clientX - host.getBoundingClientRect().left)].join(" ") : "none";
});
drop.addEventListener("drop", e => { e.preventDefault(); window.seen.push(window.last); });
</script>`)
	for _, from := range []string{"#a", "#b"} {
		if err := m.DragWithTarget(ctx, "ghost", tab.ID, TargetInternal, 0, 0, 0, 0, from, "#drop"); err != nil {
			t.Fatal(err)
		}
	}
	var seen []string
	evalJSON(t, ctx, m, "ghost", tab.ID, "window.seen", &seen)
	if len(seen) != 2 || !strings.HasPrefix(seen[0], "card rgb(1, 2, 3) ") || !strings.HasPrefix(seen[1], "custom ") {
		t.Fatalf("drag images = %q", seen)
	}
	var left bool
	evalJSON(t, ctx, m, "ghost", tab.ID, "!!document.getElementById('__dory_drag_image')", &left)
	if left {
		t.Fatal("the drag image must go away on release")
	}
}

func TestMoveWaitsWhileHolding(t *testing.T) {
	t.Parallel()
	m, ctx := newHeadlessTestManager(t, 60*time.Second)
	tab := openInternalTestPage(t, m, ctx, "react", `<!doctype html>
<style>body{margin:0}div{position:absolute;top:50px;width:100px;height:60px}#hint{display:none;top:200px}</style>
<div id="a" draggable="true">a</div><div id="b" style="left:200px">b</div><div id="hint">Crear</div>
<script>
window.log = []; let timer;
b.addEventListener("dragenter", () => { timer = setTimeout(() => {
  hint.style.display = "block"; window.ready = true; dispatchEvent(new Event("ready"));
}, 400); });
b.addEventListener("dragover", e => { e.preventDefault(); window.overs = (window.overs || 0) + 1; });
b.addEventListener("drop", e => { e.preventDefault(); log.push("drop " + !!window.ready); hint.style.display = "none"; window.ready = false; });
a.addEventListener("dragend", () => log.push("end"));
</script>`)
	for _, w := range []MoveWait{{Selector: "#hint"}, {Text: "Crear"}, {Event: "ready"}, {Expression: "window.ready"}} {
		timings, err := m.MoveWithTarget(ctx, "react", tab.ID, TargetInternal, []MoveStep{
			{Selector: "#a", Press: true}, {Selector: "#b", WaitFor: &w},
			{Release: true, WaitFor: &MoveWait{Selector: "#hint", Gone: true}},
		})
		if err != nil {
			t.Fatalf("%+v: %v", w, err)
		}
		if waited := timings[1].WaitedMS; len(timings) != 3 || waited < 100 || waited > 1500 {
			t.Fatalf("%+v: timings = %+v", w, timings)
		}
	}
	var log []string
	evalJSON(t, ctx, m, "react", tab.ID, "window.log", &log)
	if got := strings.Join(log, ","); got != strings.TrimSuffix(strings.Repeat("drop true,end,", 4), ",") {
		t.Fatalf("log = %s", got)
	}
	// Holding still keeps a native drag alive, and giving up does not drop.
	evalJSON(t, ctx, m, "react", tab.ID, "window.log = [], window.overs = 0", new(int))
	_, err := m.MoveWithTarget(ctx, "react", tab.ID, TargetInternal, []MoveStep{
		{Selector: "#a", Press: true}, {Selector: "#b", WaitFor: &MoveWait{Selector: "#never", Timeout: 600 * time.Millisecond}}, {Release: true},
	})
	if err == nil || !strings.Contains(err.Error(), "paso 2") {
		t.Fatalf("timeout = %v", err)
	}
	evalJSON(t, ctx, m, "react", tab.ID, "window.log", &log)
	var overs int
	evalJSON(t, ctx, m, "react", tab.ID, "window.overs", &overs)
	if strings.Join(log, ",") != "end" || overs < 10 {
		t.Fatalf("after giving up: log = %v, dragover = %d", log, overs)
	}
	for _, w := range []MoveWait{{}, {Text: "x", Event: "y"}, {Event: "y", Gone: true}} {
		if _, err := m.MoveWithTarget(ctx, "react", tab.ID, TargetInternal, []MoveStep{{WaitFor: &w}}); err == nil {
			t.Fatalf("%+v must fail", w)
		}
	}
}
