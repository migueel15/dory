package app

import (
	"bytes"
	"encoding/json"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/data"
)

// whiteboardTombstoneTTL keeps deleted elements long enough for an open editor
// to learn about the deletion when it merges, then drops them.
const whiteboardTombstoneTTL = 24 * time.Hour

// Whiteboard is the body of a whiteboard artifact: an Excalidraw scene. Elements
// stay as raw JSON so fields the editor adds survive a round trip through Go.
type Whiteboard struct {
	Elements []map[string]any `json:"elements"`
	AppState map[string]any   `json:"appState"`
}

// whiteboardAppState is what of the editor state belongs to the board itself.
var whiteboardAppState = []string{"viewBackgroundColor", "gridModeEnabled"}

// ParseWhiteboard reads a body; an empty one is an empty board.
func ParseWhiteboard(body string) (Whiteboard, error) {
	w := Whiteboard{Elements: []map[string]any{}, AppState: map[string]any{}}
	if strings.TrimSpace(body) == "" {
		return w, nil
	}
	dec := json.NewDecoder(strings.NewReader(body))
	dec.UseNumber()
	var raw struct {
		Elements []map[string]any `json:"elements"`
		AppState map[string]any   `json:"appState"`
	}
	if err := dec.Decode(&raw); err != nil {
		return w, data.ErrInvalid.Msgf("whiteboard body is not valid JSON: %v", err)
	}
	seen := map[string]bool{}
	for i, el := range raw.Elements {
		id, _ := el["id"].(string)
		typ, _ := el["type"].(string)
		if id == "" || typ == "" {
			return w, data.ErrInvalid.Msgf("element %d needs a string id and type", i)
		}
		if seen[id] {
			return w, data.ErrInvalid.Msgf("element id %q is repeated", id)
		}
		seen[id] = true
		w.Elements = append(w.Elements, el)
	}
	for _, k := range whiteboardAppState {
		if v, ok := raw.AppState[k]; ok {
			w.AppState[k] = v
		}
	}
	return w, nil
}

// Encode writes the stored form: one element per line, so the version history
// shows a diff per element.
func (w Whiteboard) Encode() (string, error) {
	var b bytes.Buffer
	b.WriteString("{\"type\":\"excalidraw\",\"version\":2,\"elements\":[")
	for i, el := range w.Elements {
		line, err := json.Marshal(el)
		if err != nil {
			return "", err
		}
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString("\n")
		b.Write(line)
	}
	if len(w.Elements) > 0 {
		b.WriteString("\n")
	}
	app, err := json.Marshal(w.AppState)
	if err != nil {
		return "", err
	}
	b.WriteString("],\n\"appState\":")
	b.Write(app)
	b.WriteString("}")
	return b.String(), nil
}

// normalizeWhiteboard validates a body and drops old tombstones.
func normalizeWhiteboard(body string) (string, error) {
	return normalizeWhiteboardAt(body, time.Now())
}

func normalizeWhiteboardAt(body string, now time.Time) (string, error) {
	w, err := ParseWhiteboard(body)
	if err != nil {
		return "", err
	}
	cutoff := now.Add(-whiteboardTombstoneTTL).UnixMilli()
	kept := w.Elements[:0]
	for _, el := range w.Elements {
		if del, _ := el["isDeleted"].(bool); del {
			if n, ok := el["updated"].(json.Number); !ok || mustInt(n) < cutoff {
				continue
			}
		}
		kept = append(kept, el)
	}
	w.Elements = kept
	return w.Encode()
}

func mustInt(n json.Number) int64 {
	if i, err := n.Int64(); err == nil {
		return i
	}
	f, _ := n.Float64()
	return int64(f)
}
