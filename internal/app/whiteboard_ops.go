package app

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"math"
	mrand "math/rand/v2"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/data"
)

// WhiteboardOp is one change an agent asks for, in a simplified form. The
// server turns it into Excalidraw elements; the editor fills in what is left
// (text size, order) when it loads them.
type WhiteboardOp struct {
	Op    string `json:"op" jsonschema:"add, update or delete"`
	ID    string `json:"id,omitempty" jsonschema:"Element id; choose a readable one on add (e.g. 'api'), required on update and delete"`
	Type  string `json:"type,omitempty" jsonschema:"On add: rectangle, ellipse, diamond, text, arrow, line or frame"`
	Label string `json:"label,omitempty" jsonschema:"Text inside a shape, on an arrow, the content of a text or the name of a frame"`
	// Position: absolute, or relative to another element.
	X       *float64 `json:"x,omitempty"`
	Y       *float64 `json:"y,omitempty"`
	W       *float64 `json:"w,omitempty"`
	H       *float64 `json:"h,omitempty"`
	Below   string   `json:"below,omitempty" jsonschema:"Place under this element id, centered"`
	Above   string   `json:"above,omitempty"`
	RightOf string   `json:"right_of,omitempty"`
	LeftOf  string   `json:"left_of,omitempty"`
	Gap     *float64 `json:"gap,omitempty" jsonschema:"Distance for below/above (default 80) and right_of/left_of (default 120)"`
	// Arrows and lines join two elements.
	From string `json:"from,omitempty" jsonschema:"Arrow/line start element id"`
	To   string `json:"to,omitempty" jsonschema:"Arrow/line end element id"`
	// Style.
	Stroke      string   `json:"stroke,omitempty" jsonschema:"Color name (black, gray, red, orange, yellow, green, teal, blue, violet, pink) or #hex"`
	Fill        string   `json:"fill,omitempty" jsonschema:"Background color name or #hex; 'none' for transparent"`
	StrokeStyle string   `json:"stroke_style,omitempty" jsonschema:"solid, dashed or dotted"`
	FontSize    *float64 `json:"font_size,omitempty"`
	Frame       string   `json:"frame,omitempty" jsonschema:"Put the element inside this frame id; 'none' to take it out"`
	Children    []string `json:"children,omitempty" jsonschema:"For a frame: ids of the elements it contains"`
}

// WhiteboardElement is the compact view of an element an agent reads.
type WhiteboardElement struct {
	ID     string  `json:"id"`
	Type   string  `json:"type"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	W      float64 `json:"w"`
	H      float64 `json:"h"`
	Label  string  `json:"label,omitempty"`
	From   string  `json:"from,omitempty"`
	To     string  `json:"to,omitempty"`
	Stroke string  `json:"stroke,omitempty"`
	Fill   string  `json:"fill,omitempty"`
	Frame  string  `json:"frame,omitempty"`
	Group  string  `json:"group,omitempty"`
	Points int     `json:"points,omitempty"`
}

var whiteboardColors = map[string][2]string{ // stroke, fill
	"black": {"#1e1e1e", "#e9ecef"}, "gray": {"#868e96", "#e9ecef"}, "grey": {"#868e96", "#e9ecef"},
	"red": {"#e03131", "#ffc9c9"}, "pink": {"#c2255c", "#fcc2d7"}, "violet": {"#6741d9", "#d0bfff"},
	"purple": {"#6741d9", "#d0bfff"}, "blue": {"#1971c2", "#a5d8ff"}, "teal": {"#0c8599", "#96f2d7"},
	"green": {"#2f9e44", "#b2f2bb"}, "yellow": {"#f08c00", "#ffec99"}, "orange": {"#e8590c", "#ffd8a8"},
}

func whiteboardColor(name string, fill bool) string {
	n := strings.ToLower(strings.TrimSpace(name))
	if n == "none" || n == "transparent" {
		return "transparent"
	}
	if c, ok := whiteboardColors[n]; ok {
		if fill {
			return c[1]
		}
		return c[0]
	}
	return name
}

// Summary lists the live elements; the text bound to a shape or an arrow is its
// label rather than an element of its own.
func (w Whiteboard) Summary() []WhiteboardElement {
	byID := w.index()
	out := []WhiteboardElement{}
	for _, el := range w.Elements {
		if deleted(el) {
			continue
		}
		typ := str(el, "type")
		if typ == "text" && str(el, "containerId") != "" && byID[str(el, "containerId")] != nil {
			continue
		}
		e := WhiteboardElement{ID: str(el, "id"), Type: typ, X: round(num(el, "x")), Y: round(num(el, "y")),
			W: round(num(el, "width")), H: round(num(el, "height")), Frame: str(el, "frameId")}
		if s := str(el, "strokeColor"); s != "" && s != "#1e1e1e" {
			e.Stroke = s
		}
		if f := str(el, "backgroundColor"); f != "" && f != "transparent" {
			e.Fill = f
		}
		if g, _ := el["groupIds"].([]any); len(g) > 0 {
			e.Group, _ = g[len(g)-1].(string)
		}
		switch typ {
		case "text":
			e.Label = str(el, "originalText")
			if e.Label == "" {
				e.Label = str(el, "text")
			}
		case "frame", "magicframe":
			e.Label = str(el, "name")
		case "freedraw":
			p, _ := el["points"].([]any)
			e.Points = len(p)
		}
		if typ == "arrow" || typ == "line" {
			e.From, e.To = bindingID(el, "startBinding"), bindingID(el, "endBinding")
		}
		if e.Label == "" {
			e.Label = boundText(el, byID)
		}
		out = append(out, e)
	}
	return out
}

// ApplyOps changes the board and returns the ids it touched, in order.
func (w *Whiteboard) ApplyOps(ops []WhiteboardOp, now time.Time) ([]string, error) {
	touched := []string{}
	for i, op := range ops {
		id, err := w.apply(op, now)
		if err != nil {
			return nil, data.ErrInvalid.Msgf("op %d (%s %s): %s", i, op.Op, op.ID, strings.TrimPrefix(err.Error(), "invalid: "))
		}
		touched = append(touched, id)
	}
	return touched, nil
}

func (w *Whiteboard) apply(op WhiteboardOp, now time.Time) (string, error) {
	op.Label = normalizeLabel(op.Label)
	byID := w.index()
	switch op.Op {
	case "add":
		return w.add(op, byID, now)
	case "update":
		el := byID[op.ID]
		if el == nil || deleted(el) {
			return "", data.ErrInvalid.Msgf("no element %q", op.ID)
		}
		return op.ID, w.update(el, op, byID, now)
	case "delete":
		el := byID[op.ID]
		if el == nil || deleted(el) {
			return "", data.ErrInvalid.Msgf("no element %q", op.ID)
		}
		w.remove(el, byID, now)
		return op.ID, nil
	}
	return "", data.ErrInvalid.Msgf("op must be add, update or delete")
}

func (w *Whiteboard) add(op WhiteboardOp, byID map[string]map[string]any, now time.Time) (string, error) {
	id := op.ID
	if id == "" {
		id = newElementID()
	}
	if old := byID[id]; old != nil && !deleted(old) {
		return "", data.ErrInvalid.Msgf("id %q already exists", id)
	}
	el := map[string]any{"id": id, "type": op.Type, "strokeColor": "#1e1e1e", "backgroundColor": "transparent",
		"fillStyle": "solid", "strokeWidth": 2, "roughness": 1, "opacity": 100, "groupIds": []any{}, "boundElements": []any{}}
	switch op.Type {
	case "rectangle", "ellipse", "diamond":
		el["roundness"] = map[string]any{"type": 3}
		// Wide and tall enough for the label at the editor's font (about 13 px
		// a character at size 20); an ellipse or a diamond only fits text in
		// its middle, so it needs more room.
		tw, th := measureLabel(op.Label, 20)
		w0 := math.Max(160, tw+60)
		h0 := math.Max(80, th+40)
		if op.Type != "rectangle" {
			w0, h0 = w0*1.4, math.Max(100, h0*1.4)
		}
		el["width"], el["height"] = w0, h0
	case "text":
		if op.Label == "" {
			return "", data.ErrInvalid.Msgf("text needs a label")
		}
		fs := 20.0
		if op.FontSize != nil {
			fs = *op.FontSize
		}
		tw, th := measureLabel(op.Label, fs)
		el["text"], el["originalText"], el["fontSize"], el["fontFamily"] = op.Label, op.Label, fs, 5
		el["textAlign"], el["verticalAlign"], el["lineHeight"], el["autoResize"] = "left", "top", 1.25, true
		el["width"], el["height"] = tw, th
	case "frame":
		el["name"], el["width"], el["height"] = op.Label, 600.0, 400.0
		el["strokeWidth"], el["roughness"] = 2, 0
	case "arrow", "line":
		if op.From == "" || op.To == "" {
			return "", data.ErrInvalid.Msgf("%s needs from and to", op.Type)
		}
		if op.Type == "arrow" {
			el["endArrowhead"] = "arrow"
		}
		el["roundness"] = map[string]any{"type": 2}
	default:
		return "", data.ErrInvalid.Msgf("type must be rectangle, ellipse, diamond, text, arrow, line or frame")
	}
	el["x"], el["y"] = 0.0, 0.0
	if op.Type != "arrow" && op.Type != "line" {
		if b := w.bounds(); b != nil && op.X == nil && op.Below == "" && op.Above == "" && op.RightOf == "" && op.LeftOf == "" {
			el["x"], el["y"] = b[0], b[3]+60 // under everything else
		}
	}
	touch(el, now)
	el["version"] = 1
	w.Elements = append(w.Elements, el)
	byID[id] = el
	return id, w.update(el, op, byID, now)
}

func (w *Whiteboard) update(el map[string]any, op WhiteboardOp, byID map[string]map[string]any, now time.Time) error {
	typ := str(el, "type")
	if op.W != nil {
		el["width"] = *op.W
	}
	if op.H != nil {
		el["height"] = *op.H
	}
	if op.X != nil {
		el["x"] = *op.X
	}
	if op.Y != nil {
		el["y"] = *op.Y
	}
	if err := w.place(el, op, byID); err != nil {
		return err
	}
	if op.Stroke != "" {
		el["strokeColor"] = whiteboardColor(op.Stroke, false)
	}
	if op.Fill != "" {
		el["backgroundColor"] = whiteboardColor(op.Fill, true)
	}
	if op.StrokeStyle != "" {
		el["strokeStyle"] = op.StrokeStyle
	}
	if op.FontSize != nil && typ == "text" {
		el["fontSize"] = *op.FontSize
	}
	if op.Frame != "" {
		if op.Frame == "none" {
			el["frameId"] = nil
		} else if f := byID[op.Frame]; f == nil || str(f, "type") != "frame" {
			return data.ErrInvalid.Msgf("no frame %q", op.Frame)
		} else {
			el["frameId"] = op.Frame
		}
	}
	if typ == "arrow" || typ == "line" {
		if err := w.connect(el, op, byID, now); err != nil {
			return err
		}
	}
	if op.Label != "" {
		switch typ {
		case "text":
			el["text"], el["originalText"] = op.Label, op.Label
		case "frame":
			el["name"] = op.Label
		default:
			w.setLabel(el, op.Label, byID, now)
		}
	}
	if typ == "frame" {
		for _, c := range op.Children {
			child := byID[c]
			if child == nil {
				return data.ErrInvalid.Msgf("no element %q for the frame", c)
			}
			child["frameId"] = str(el, "id")
			touch(child, now)
		}
		w.fitFrame(el, byID)
	}
	w.syncLabelPosition(el, byID, now)
	w.reroute(str(el, "id"), byID, now)
	touch(el, now)
	// The editor clips a frame's children: it grows to keep them visible.
	if f := byID[str(el, "frameId")]; f != nil && typ != "frame" && !deleted(f) {
		w.fitFrame(f, byID)
		touch(f, now)
	}
	return nil
}

// place puts el next to another element.
func (w *Whiteboard) place(el map[string]any, op WhiteboardOp, byID map[string]map[string]any) error {
	for _, rel := range []struct{ id, dir string }{{op.Below, "below"}, {op.Above, "above"}, {op.RightOf, "right"}, {op.LeftOf, "left"}} {
		if rel.id == "" {
			continue
		}
		a := byID[rel.id]
		if a == nil || deleted(a) {
			return data.ErrInvalid.Msgf("no element %q to place against", rel.id)
		}
		// Side by side leaves room for an arrow label.
		gap := map[string]float64{"below": 80, "above": 80, "right": 120, "left": 120}[rel.dir]
		if op.Gap != nil {
			gap = *op.Gap
		}
		ax, ay, aw, ah := num(a, "x"), num(a, "y"), num(a, "width"), num(a, "height")
		w0, h0 := num(el, "width"), num(el, "height")
		switch rel.dir {
		case "below":
			el["x"], el["y"] = ax+aw/2-w0/2, ay+ah+gap
		case "above":
			el["x"], el["y"] = ax+aw/2-w0/2, ay-gap-h0
		case "right":
			el["x"], el["y"] = ax+aw+gap, ay+ah/2-h0/2
		case "left":
			el["x"], el["y"] = ax-gap-w0, ay+ah/2-h0/2
		}
	}
	return nil
}

// connect binds an arrow or line to its ends and draws it between them.
func (w *Whiteboard) connect(el map[string]any, op WhiteboardOp, byID map[string]map[string]any, now time.Time) error {
	for _, end := range []struct{ id, key string }{{op.From, "startBinding"}, {op.To, "endBinding"}} {
		if end.id == "" {
			continue
		}
		t := byID[end.id]
		if t == nil || deleted(t) {
			return data.ErrInvalid.Msgf("no element %q to connect", end.id)
		}
		if old := bindingID(el, end.key); old != "" && byID[old] != nil {
			unbind(byID[old], str(el, "id"))
		}
		el[end.key] = map[string]any{"elementId": end.id, "focus": 0, "gap": 8}
		bind(t, str(el, "id"), "arrow")
		touch(t, now)
	}
	route(el, byID)
	return nil
}

// reroute redraws the arrows bound to an element that moved.
func (w *Whiteboard) reroute(id string, byID map[string]map[string]any, now time.Time) {
	for _, el := range w.Elements {
		if t := str(el, "type"); (t == "arrow" || t == "line") && !deleted(el) && (bindingID(el, "startBinding") == id || bindingID(el, "endBinding") == id) {
			route(el, byID)
			w.syncLabelPosition(el, byID, now)
			touch(el, now)
		}
	}
}

// route draws a straight segment between the edges of the two bound elements.
func route(el map[string]any, byID map[string]map[string]any) {
	a, b := byID[bindingID(el, "startBinding")], byID[bindingID(el, "endBinding")]
	if a == nil || b == nil {
		return
	}
	acx, acy := num(a, "x")+num(a, "width")/2, num(a, "y")+num(a, "height")/2
	bcx, bcy := num(b, "x")+num(b, "width")/2, num(b, "y")+num(b, "height")/2
	sx, sy := edge(a, bcx, bcy)
	ex, ey := edge(b, acx, acy)
	el["x"], el["y"] = sx, sy
	el["points"] = []any{[]any{0.0, 0.0}, []any{ex - sx, ey - sy}}
	el["width"], el["height"] = math.Abs(ex-sx), math.Abs(ey-sy)
}

// edge is where the line from the center of el towards (tx, ty) leaves its box, plus a gap.
func edge(el map[string]any, tx, ty float64) (float64, float64) {
	w0, h0 := num(el, "width")/2+8, num(el, "height")/2+8
	cx, cy := num(el, "x")+num(el, "width")/2, num(el, "y")+num(el, "height")/2
	dx, dy := tx-cx, ty-cy
	if dx == 0 && dy == 0 {
		return cx, cy
	}
	s := math.Min(w0/math.Max(math.Abs(dx), 1e-9), h0/math.Max(math.Abs(dy), 1e-9))
	return cx + dx*s, cy + dy*s
}

// setLabel writes the text bound to a shape or an arrow, creating it if needed.
func (w *Whiteboard) setLabel(el map[string]any, label string, byID map[string]map[string]any, now time.Time) {
	if t := byID[boundTextID(el)]; t != nil && !deleted(t) {
		t["text"], t["originalText"] = label, label
		touch(t, now)
		return
	}
	id := str(el, "id") + "-label"
	if byID[id] != nil {
		id = newElementID()
	}
	t := map[string]any{"id": id, "type": "text", "text": label, "originalText": label, "containerId": str(el, "id"),
		"fontSize": 20, "fontFamily": 5, "textAlign": "center", "verticalAlign": "middle", "lineHeight": 1.25, "autoResize": true,
		"strokeColor": "#1e1e1e", "backgroundColor": "transparent", "groupIds": []any{}, "boundElements": nil,
		"frameId": el["frameId"], "version": 1}
	touch(t, now)
	w.Elements = append(w.Elements, t)
	byID[id] = t
	bind(el, id, "text")
}

func normalizeLabel(s string) string {
	return strings.ReplaceAll(s, `\n`, "\n")
}

func measureLabel(s string, fontSize float64) (float64, float64) {
	if fontSize <= 0 {
		fontSize = 20
	}
	lines := strings.Split(s, "\n")
	maxRunes := 0
	for _, l := range lines {
		if n := len([]rune(l)); n > maxRunes {
			maxRunes = n
		}
	}
	return float64(maxRunes) * fontSize * 0.65, float64(len(lines)) * fontSize * 1.25
}

// syncLabelPosition keeps a bound label roughly centered; the editor refines it.
func (w *Whiteboard) syncLabelPosition(el map[string]any, byID map[string]map[string]any, now time.Time) {
	t := byID[boundTextID(el)]
	if t == nil {
		return
	}
	text := str(t, "text")
	fs := num(t, "fontSize")
	if fs <= 0 {
		fs = 20
	}
	tw, th := measureLabel(text, fs)
	cx, cy := num(el, "x")+num(el, "width")/2, num(el, "y")+num(el, "height")/2
	if p, _ := el["points"].([]any); len(p) == 2 { // arrow: the middle of the segment
		if end, ok := p[1].([]any); ok && len(end) == 2 {
			cx, cy = num(el, "x")+toFloat(end[0])/2, num(el, "y")+toFloat(end[1])/2
		}
	} else if maxW := num(el, "width") - 20; maxW > 0 && tw > maxW {
		// Estimate wrapped height when the text is wider than its container.
		wrapped := math.Ceil(tw / maxW)
		tw = maxW
		th = math.Max(th, wrapped*fs*1.25)
	}
	t["x"], t["y"], t["width"], t["height"] = cx-tw/2, cy-th/2, tw, th
	t["frameId"] = el["frameId"]
	touch(t, now)
}

// fitFrame grows a frame around its children.
func (w *Whiteboard) fitFrame(f map[string]any, byID map[string]map[string]any) {
	minX, minY, maxX, maxY := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	for _, el := range w.Elements {
		if str(el, "frameId") != str(f, "id") || deleted(el) {
			continue
		}
		minX, minY = math.Min(minX, num(el, "x")), math.Min(minY, num(el, "y"))
		maxX, maxY = math.Max(maxX, num(el, "x")+num(el, "width")), math.Max(maxY, num(el, "y")+num(el, "height"))
	}
	if math.IsInf(minX, 1) {
		return
	}
	f["x"], f["y"], f["width"], f["height"] = minX-40, minY-40, maxX-minX+80, maxY-minY+80
}

func (w *Whiteboard) remove(el map[string]any, byID map[string]map[string]any, now time.Time) {
	id := str(el, "id")
	el["isDeleted"] = true
	touch(el, now)
	if t := byID[boundTextID(el)]; t != nil {
		t["isDeleted"] = true
		touch(t, now)
	}
	for _, o := range w.Elements {
		changed := false
		for _, k := range []string{"startBinding", "endBinding"} {
			if bindingID(o, k) == id {
				o[k], changed = nil, true
			}
		}
		if str(o, "frameId") == id {
			o["frameId"], changed = nil, true
		}
		if changed {
			touch(o, now)
		}
	}
	for _, k := range []string{"startBinding", "endBinding"} {
		if t := byID[bindingID(el, k)]; t != nil {
			unbind(t, id)
			touch(t, now)
		}
	}
}

// bounds is the box of the live elements: minX, minY, maxX, maxY.
func (w Whiteboard) bounds() []float64 {
	var b []float64
	for _, el := range w.Elements {
		if deleted(el) || str(el, "containerId") != "" {
			continue
		}
		x, y := num(el, "x"), num(el, "y")
		x2, y2 := x+num(el, "width"), y+num(el, "height")
		if b == nil {
			b = []float64{x, y, x2, y2}
			continue
		}
		b[0], b[1], b[2], b[3] = math.Min(b[0], x), math.Min(b[1], y), math.Max(b[2], x2), math.Max(b[3], y2)
	}
	return b
}

func (w Whiteboard) index() map[string]map[string]any {
	m := make(map[string]map[string]any, len(w.Elements))
	for _, el := range w.Elements {
		m[str(el, "id")] = el
	}
	return m
}

// touch marks an element as changed so editors take this version when merging.
func touch(el map[string]any, now time.Time) {
	el["version"] = int64(num(el, "version")) + 1
	el["versionNonce"] = mrand.Int32()
	el["updated"] = now.UnixMilli()
	if _, ok := el["seed"]; !ok {
		el["seed"] = mrand.Int32N(1 << 30)
	}
}

func bind(el map[string]any, id, typ string) {
	list, _ := el["boundElements"].([]any)
	for _, b := range list {
		if m, ok := b.(map[string]any); ok && m["id"] == id {
			return
		}
	}
	el["boundElements"] = append(list, map[string]any{"id": id, "type": typ})
}

func unbind(el map[string]any, id string) {
	list, _ := el["boundElements"].([]any)
	out := []any{}
	for _, b := range list {
		if m, ok := b.(map[string]any); !ok || m["id"] != id {
			out = append(out, b)
		}
	}
	el["boundElements"] = out
}

func boundTextID(el map[string]any) string {
	list, _ := el["boundElements"].([]any)
	for _, b := range list {
		if m, ok := b.(map[string]any); ok && m["type"] == "text" {
			id, _ := m["id"].(string)
			return id
		}
	}
	return ""
}

func boundText(el map[string]any, byID map[string]map[string]any) string {
	t := byID[boundTextID(el)]
	if t == nil || deleted(t) {
		return ""
	}
	if s := str(t, "originalText"); s != "" {
		return s
	}
	return str(t, "text")
}

func bindingID(el map[string]any, key string) string {
	b, _ := el[key].(map[string]any)
	id, _ := b["elementId"].(string)
	return id
}

func deleted(el map[string]any) bool { d, _ := el["isDeleted"].(bool); return d }

func str(el map[string]any, key string) string { s, _ := el[key].(string); return s }

func num(el map[string]any, key string) float64 { return toFloat(el[key]) }

func toFloat(v any) float64 {
	switch n := v.(type) {
	case float64:
		return n
	case int:
		return float64(n)
	case int64:
		return float64(n)
	case int32:
		return float64(n)
	case json.Number:
		f, _ := n.Float64()
		return f
	}
	return 0
}

func round(f float64) float64 { return math.Round(f) }

func newElementID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// ApplyWhiteboard runs ops on a board artifact. With base >= 0 it refuses the
// change when the board is no longer at that revision.
func (s *Artifacts) ApplyWhiteboard(ctx context.Context, id string, ops []WhiteboardOp, base int64, author string) (data.Artifact, []string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur, err := s.active(ctx, id)
	if err != nil {
		return cur, nil, err
	}
	if cur.Kind != "whiteboard" {
		return cur, nil, data.ErrInvalid.Msgf("artifact %s is a %s, not a whiteboard", id, cur.Kind)
	}
	if base >= 0 && base != cur.Revision {
		return cur, nil, ErrArtifactConflict.Msgf("now at revision %d", cur.Revision).With("revision", cur.Revision)
	}
	board, err := ParseWhiteboard(cur.Body)
	if err != nil {
		return cur, nil, err
	}
	ids, err := board.ApplyOps(ops, time.Now())
	if err != nil {
		return cur, nil, err
	}
	body, err := board.Encode()
	if err != nil {
		return cur, nil, err
	}
	out, err := s.write(ctx, cur, body, cur.Revision, author)
	return out, ids, err
}
