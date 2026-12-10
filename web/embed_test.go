package web

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestEmbeddedHandlerETagAndGzip(t *testing.T) {
	largeJS := strings.Repeat("console.log('hello dory');\n", 100)
	fsys := fstest.MapFS{
		"index.html":          {Data: []byte("<!doctype html><html><body>dory</body></html>")},
		"assets/app-12345.js": {Data: []byte(largeJS)},
	}
	h := handlerForFS(fsys)

	// 1. Gzip + ETag + immutable Cache-Control on large JS asset.
	req := httptest.NewRequest(http.MethodGet, "/assets/app-12345.js", nil)
	req.Header.Set("Accept-Encoding", "gzip, deflate")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	etag := rec.Header().Get("ETag")
	if etag == "" {
		t.Fatal("missing ETag header")
	}
	if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
		t.Fatalf("Content-Encoding = %q, want gzip", got)
	}
	if got := rec.Header().Get("Cache-Control"); !strings.Contains(got, "immutable") {
		t.Fatalf("Cache-Control = %q, want immutable", got)
	}
	zr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	plain, err := io.ReadAll(zr)
	zr.Close()
	if err != nil {
		t.Fatalf("gzip read: %v", err)
	}
	if string(plain) != largeJS {
		t.Fatalf("decompressed body mismatch")
	}

	// 2. If-None-Match returns 304 Not Modified with empty body.
	req304 := httptest.NewRequest(http.MethodGet, "/assets/app-12345.js", nil)
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	h.ServeHTTP(rec304, req304)

	if rec304.Code != http.StatusNotModified {
		t.Fatalf("status = %d, want 304", rec304.Code)
	}
	if rec304.Body.Len() != 0 {
		t.Fatalf("304 body should be empty, got %d bytes", rec304.Body.Len())
	}

	// 3. SPA fallback serves index.html with ETag and no-cache.
	reqSPA := httptest.NewRequest(http.MethodGet, "/threads/123", nil)
	recSPA := httptest.NewRecorder()
	h.ServeHTTP(recSPA, reqSPA)
	if recSPA.Code != http.StatusOK {
		t.Fatalf("SPA fallback status = %d, want 200", recSPA.Code)
	}
	if recSPA.Header().Get("ETag") == "" {
		t.Fatal("SPA fallback missing ETag")
	}
	if got := recSPA.Header().Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("SPA fallback Cache-Control = %q, want no-cache", got)
	}
}

func TestEmbeddedHandlerMissingAssetIsNotFound(t *testing.T) {
	fsys := fstest.MapFS{
		"index.html": {Data: []byte("<!doctype html><html><body>dory</body></html>")},
	}
	h := handlerForFS(fsys)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/assets/old-build.js", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing asset status = %d, want 404", rec.Code)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/tasks", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "dory") {
		t.Fatalf("SPA route status = %d, want index.html", rec.Code)
	}
}

func TestDiskHandlerPicksUpNewBuild(t *testing.T) {
	fsys := fstest.MapFS{"index.html": {Data: []byte("<head></head>v1")}}
	h := diskHandler(fsys)
	get := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec
	}
	body := get("/").Body.String()
	if !strings.Contains(body, devBuildPath) || !strings.HasSuffix(body, "</head>v1") {
		t.Fatalf("body = %q, want the reload script and v1", body)
	}
	if got := get(devBuildPath).Body.String(); got != "" {
		t.Fatalf("build = %q before the folder settles, want empty", got)
	}
	time.Sleep(devSettle)
	first := get(devBuildPath).Body.String()
	if first == "" {
		t.Fatal("no build reported once the folder settled")
	}
	fsys["index.html"] = &fstest.MapFile{Data: []byte("<head></head>v2!")}
	fsys["assets/app-2.js"] = &fstest.MapFile{Data: []byte("js")}
	if got := get(devBuildPath).Body.String(); got != first {
		t.Fatalf("build changed to %q before settling", got)
	}
	if body := get("/").Body.String(); !strings.HasSuffix(body, "v2!") {
		t.Fatalf("body = %q, want v2!", body)
	}
	if rec := get("/assets/app-2.js"); rec.Code != http.StatusOK {
		t.Fatalf("new asset status = %d, want 200", rec.Code)
	}
	time.Sleep(devSettle)
	if got := get(devBuildPath).Body.String(); got == "" || got == first {
		t.Fatalf("build = %q after the new build settled, want a new value", got)
	}
}

func TestEmbeddedHandlerModuleContentTypes(t *testing.T) {
	fsys := fstest.MapFS{
		"index.html":                      {Data: []byte("<!doctype html><html></html>")},
		"assets/pdf.worker.min-abc.mjs":   {Data: []byte("export const ok = true;\n")},
		"assets/app-abc.js":               {Data: []byte("console.log('ok');\n")},
		"assets/styles-abc.css":           {Data: []byte("body { color: red; }\n")},
		"assets/module-abc.wasm":          {Data: []byte{0x00, 0x61, 0x73, 0x6d}},
	}
	h := handlerForFS(fsys)

	cases := []struct {
		path string
		want string
	}{
		{"/assets/pdf.worker.min-abc.mjs", "text/javascript; charset=utf-8"},
		{"/assets/app-abc.js", "text/javascript; charset=utf-8"},
		{"/assets/styles-abc.css", "text/css; charset=utf-8"},
		{"/assets/module-abc.wasm", "application/wasm"},
	}
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, tc.path, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d, want 200", tc.path, rec.Code)
		}
		if got := rec.Header().Get("Content-Type"); got != tc.want {
			t.Fatalf("%s Content-Type = %q, want %q", tc.path, got, tc.want)
		}
	}
}
