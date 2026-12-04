package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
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

// maxWhiteboardPreview bounds the PNG an editor uploads.
const maxWhiteboardPreview = 8 << 20

// The preview is a PNG the editor exports after the board settles. It is a
// local file of this node, not replicated: it only lets an agent look at
// strokes that the element summary cannot describe.
func (s *Artifacts) previewPath(id string) string {
	return filepath.Join(s.DataDir, "whiteboard-previews", id+".png")
}

// SaveWhiteboardPreview stores the PNG of a board at a revision.
func (s *Artifacts) SaveWhiteboardPreview(ctx context.Context, id string, revision int64, png []byte) error {
	a, err := s.Get(ctx, id)
	if err != nil {
		return err
	}
	if a.Kind != "whiteboard" {
		return data.ErrInvalid.Msgf("artifact %q is not a whiteboard", id)
	}
	if len(png) > maxWhiteboardPreview || !bytes.HasPrefix(png, []byte("\x89PNG")) {
		return data.ErrInvalid.Msgf("the preview must be a PNG under %d bytes", maxWhiteboardPreview)
	}
	path := s.previewPath(a.ID)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	// Two editors may upload at once: each writes its own temporary files, and
	// the revision is renamed into place first so a reader never pairs a new
	// image with an older revision than it shows.
	if err := writeAtomic(path+".rev", []byte(strconv.FormatInt(revision, 10))); err != nil {
		return err
	}
	return writeAtomic(path, png)
}

func writeAtomic(path string, raw []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+".*.tmp")
	if err != nil {
		return err
	}
	_, err = tmp.Write(raw)
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp.Name(), path)
	}
	if err != nil {
		_ = os.Remove(tmp.Name())
	}
	return err
}

// removePreview drops the local PNG of a board.
func (s *Artifacts) removePreview(id string) {
	if !safeName(id) || s.DataDir == "" {
		return
	}
	path := s.previewPath(id)
	_ = os.Remove(path)
	_ = os.Remove(path + ".rev")
}

// PurgeOrphanPreviews drops the previews of boards that no longer exist on
// this node and the temporary files of interrupted uploads.
func (s *Artifacts) PurgeOrphanPreviews(ctx context.Context) error {
	if s.DataDir == "" {
		return nil
	}
	dir := filepath.Join(s.DataDir, "whiteboard-previews")
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	all, err := s.Store.Artifacts().ListAll(ctx, data.Filter{Fields: map[string]any{"kind": "whiteboard"}, IncludeArchived: true})
	if err != nil {
		return err
	}
	boards := make(map[string]bool, len(all))
	for _, a := range all {
		boards[a.ID] = true
	}
	stale := time.Now().Add(-time.Hour)
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() {
			continue
		}
		if strings.HasSuffix(name, ".tmp") {
			if info, err := e.Info(); err == nil && info.ModTime().Before(stale) {
				_ = os.Remove(filepath.Join(dir, name))
			}
			continue
		}
		id := strings.TrimSuffix(strings.TrimSuffix(name, ".rev"), ".png")
		if !boards[id] {
			_ = os.Remove(filepath.Join(dir, name))
		}
	}
	return nil
}

// WhiteboardPreview gives the path of the last PNG of a board and the revision
// it shows; it is older than the board when no editor has been open since.
func (s *Artifacts) WhiteboardPreview(ctx context.Context, id string) (string, int64, data.Artifact, error) {
	a, err := s.Get(ctx, id)
	if err != nil {
		return "", 0, a, err
	}
	if a.Kind != "whiteboard" {
		return "", 0, a, data.ErrInvalid.Msgf("artifact %q is not a whiteboard", id)
	}
	path := s.previewPath(a.ID)
	if _, err := os.Stat(path); err != nil {
		return "", 0, a, data.ErrNotFound.Msgf("whiteboard %q has no preview yet: it is made when the user opens the board in Dory", id)
	}
	raw, _ := os.ReadFile(path + ".rev")
	rev, _ := strconv.ParseInt(strings.TrimSpace(string(raw)), 10, 64)
	return path, rev, a, nil
}
