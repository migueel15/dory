package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func TestArtifactRoutes(t *testing.T) {
	db, err := localdb.Open(t.Context(), filepath.Join(t.TempDir(), "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	(&Server{Artifacts: &app.Artifacts{Store: data.New(db, log)}}).mountArtifacts(mux)
	call := func(method, path, body string, status int) string {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, path, strings.NewReader(body)))
		if w.Code != status {
			t.Fatalf("%s %s = %d %s", method, path, w.Code, w.Body)
		}
		return w.Body.String()
	}
	var a data.Artifact
	if err := json.Unmarshal([]byte(call("POST", "/api/artifacts", `{"title":"Notas"}`, 201)), &a); err != nil {
		t.Fatal(err)
	}
	at := "/api/artifacts/" + a.ID
	call("PUT", at+"/body", `{"body":"hola","revision":1}`, 200)
	call("PUT", at+"/body", `{"body":"pisado","revision":1}`, 409)
	call("PATCH", at, `{"title":"Otras"}`, 200)
	call("DELETE", at, "", 204)
	if got := call("GET", "/api/artifacts?archived=true&q=hola", "", 200); !strings.Contains(got, "Otras") {
		t.Fatalf("trash = %s", got)
	}
	call("POST", at+"/restore", "", 200)
}

func TestAppAndHTMLArtifactRoutesAndData(t *testing.T) {
	db, err := localdb.Open(t.Context(), filepath.Join(t.TempDir(), "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	mux := http.NewServeMux()
	(&Server{Artifacts: &app.Artifacts{Store: store}}).mountArtifacts(mux)

	call := func(method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, path, strings.NewReader(body)))
		if w.Code != status {
			t.Fatalf("%s %s = %d %s", method, path, w.Code, w.Body)
		}
		return w
	}

	// Invalid TSX rejected on create with 400.
	call("POST", "/api/artifacts", `{"kind":"app","title":"Bad","body":"export default function App() { return <div> }"}`, 400)

	// Valid app artifact.
	var appArt data.Artifact
	res := call("POST", "/api/artifacts", `{"kind":"app","title":"Counter","body":"export default function App() { return <h1>Hi</h1>; }"}`, 201)
	if err := json.Unmarshal(res.Body.Bytes(), &appArt); err != nil {
		t.Fatal(err)
	}

	// Render endpoint returns HTML with sandbox CSP and importmap.
	rendered := call("GET", "/api/artifacts/"+appArt.ID+"/render?theme=dark", "", 200)
	if csp := rendered.Header().Get("Content-Security-Policy"); csp != "sandbox allow-scripts allow-popups" {
		t.Fatalf("unexpected CSP: %q", csp)
	}
	if !strings.Contains(rendered.Body.String(), `<script type="importmap">`) {
		t.Fatalf("expected importmap in rendered app")
	}

	// Embedded lib endpoint serves JS with CORS.
	lib := call("GET", "/api/artifact-libs/react.js", "", 200)
	if lib.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("expected CORS * on artifact-libs")
	}

	// Data storage API: set, get, list, delete, size limit.
	base := "/api/artifacts/" + appArt.ID + "/data"
	call("PUT", base+"/count", `{"value":"42"}`, 200)
	got := call("GET", base+"/count", "", 200)
	if !strings.Contains(got.Body.String(), `"42"`) {
		t.Fatalf("unexpected data get: %s", got.Body)
	}
	list := call("GET", base, "", 200)
	if !strings.Contains(list.Body.String(), `"count"`) {
		t.Fatalf("unexpected data list: %s", list.Body)
	}
	// Value over 64 KB rejected with 413.
	big := strings.Repeat("a", app.MaxArtifactDataValue+1)
	call("PUT", base+"/big", `{"value":"`+big+`"}`, 413)

	// Delete tombstones the key.
	call("DELETE", base+"/count", "", 204)
	afterDel := call("GET", base+"/count", "", 200)
	if !strings.Contains(afterDel.Body.String(), `"value":null`) {
		t.Fatalf("expected null after delete, got %s", afterDel.Body)
	}

	// Archiving keeps data; purging removes it.
	call("PUT", base+"/keep", `{"value":"yes"}`, 200)
	call("DELETE", "/api/artifacts/"+appArt.ID, "", 204)
	if got := call("GET", base+"/keep", "", 200); !strings.Contains(got.Body.String(), `"yes"`) {
		t.Fatalf("expected data to survive archive, got %s", got.Body)
	}
	if _, err := store.Purge(t.Context(), "test", []oplog.Target{{Entity: "artifact", ID: appArt.ID}}); err != nil {
		t.Fatalf("Purge failed: %v", err)
	}
	rows, err := store.ArtifactData().ListAll(t.Context(), data.Filter{Fields: map[string]any{"artifact_id": appArt.ID}, IncludeArchived: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 0 {
		t.Fatalf("expected artifact_data purged, got %d rows", len(rows))
	}
}
