//go:build dorydev

package web

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestParseDevProxyURL(t *testing.T) {
	valid := []string{
		"http://127.0.0.1:5173",
		"http://127.0.0.1:8080/",
	}
	for _, raw := range valid {
		if _, ok := parseDevProxyURL(raw); !ok {
			t.Errorf("parseDevProxyURL(%q) = false, want true", raw)
		}
	}
	invalid := []string{
		"",
		"https://127.0.0.1:5173",
		"http://localhost:5173",
		"http://0.0.0.0:5173",
		"http://192.168.1.10:5173",
		"http://127.0.0.1",
		"http://127.0.0.1:0",
		"http://127.0.0.1:99999",
		"http://user:pass@127.0.0.1:5173",
		"http://127.0.0.1:5173/extra",
		"http://127.0.0.1:5173?a=1",
	}
	for _, raw := range invalid {
		if _, ok := parseDevProxyURL(raw); ok {
			t.Errorf("parseDevProxyURL(%q) = true, want false", raw)
		}
	}
}

func TestDevProxyPreservesHostAndHandles502(t *testing.T) {
	var gotHost string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotHost = r.Host
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		_, _ = io.WriteString(w, "console.log('ok')")
	}))
	defer upstream.Close()

	t.Setenv("DORY_WEB_PROXY", upstream.URL)
	h := Handler()

	req := httptest.NewRequest(http.MethodGet, "http://dev.dorlab.net:8443/src/main.tsx", nil)
	req.Host = "dev.dorlab.net:8443"
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if gotHost != "dev.dorlab.net:8443" {
		t.Fatalf("upstream Host = %q, want %q", gotHost, "dev.dorlab.net:8443")
	}

	upstream.Close()
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req)
	if rec2.Code != http.StatusBadGateway {
		t.Fatalf("status when upstream closed = %d, want 502", rec2.Code)
	}
	if !strings.Contains(rec2.Body.String(), "refresh") && !strings.Contains(rec2.Body.String(), "reload") {
		t.Fatalf("502 body does not auto-reload: %q", rec2.Body.String())
	}
}
