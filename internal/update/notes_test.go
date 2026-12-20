package update

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestParseReleaseBody(t *testing.T) {
	body := `## What's Changed
* feat(web): mostrar novedades al actualizar by @migueel15 in https://github.com/migueel15/dory/pull/610
* fix(queue): pausar cola al editar un mensaje (#608) by @migueel15 in https://github.com/migueel15/dory/pull/608
- Mejora general de rendimiento

**Full Changelog**: https://github.com/migueel15/dory/compare/v1.0.0...v1.1.0
`
	notes := parseReleaseBody(body)
	if len(notes) != 3 {
		t.Fatalf("got %d notes: %+v", len(notes), notes)
	}
	if notes[0].Kind != "feat" || notes[0].Scope != "web" || notes[0].Text != "Mostrar novedades al actualizar" {
		t.Fatalf("notes[0] = %+v", notes[0])
	}
	if notes[1].Kind != "fix" || notes[1].Scope != "queue" || notes[1].Text != "Pausar cola al editar un mensaje" {
		t.Fatalf("notes[1] = %+v", notes[1])
	}
	if notes[2].Kind != "other" || notes[2].Text != "Mejora general de rendimiento" {
		t.Fatalf("notes[2] = %+v", notes[2])
	}
}

func TestFetchReleaseInfoNightlyUsesCompare(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/compare/") {
			json.NewEncoder(w).Encode(map[string]any{
				"commits": []map[string]any{
					{"commit": map[string]string{"message": "chore: bump deps"}},
					{"commit": map[string]string{"message": "fix(ui): corregir alineación del botón (#601)"}},
					{"commit": map[string]string{"message": "feat(update): mostrar novedades de la versión (#609)\n\nCuerpo largo"}},
					{"commit": map[string]string{"message": "Merge pull request #602 from migueel15/test"}},
				},
			})
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(srv.Close)
	prevAPI := api
	api = srv.URL
	t.Cleanup(func() { api = prevAPI })

	info := fetchReleaseInfo(context.Background(), "nightly", "nightly-1225", "aaaaaaa", "bbbbbbb")
	if info == nil || info.Tag != "nightly-1225" || info.Title != "Nightly 1225" || !strings.HasSuffix(info.URL, "/compare/aaaaaaa...bbbbbbb") {
		t.Fatalf("info = %+v", info)
	}
	if len(info.Notes) != 2 {
		t.Fatalf("got %d notes: %+v", len(info.Notes), info.Notes)
	}
	// Feats are ranked before fixes.
	if info.Notes[0].Kind != "feat" || info.Notes[0].Text != "Mostrar novedades de la versión" {
		t.Fatalf("notes[0] = %+v", info.Notes[0])
	}
	if info.Notes[1].Kind != "fix" || info.Notes[1].Text != "Corregir alineación del botón" {
		t.Fatalf("notes[1] = %+v", info.Notes[1])
	}
}
