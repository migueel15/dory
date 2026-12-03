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
