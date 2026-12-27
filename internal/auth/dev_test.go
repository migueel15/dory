//go:build dorydev

package auth

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/migueel15/dory/internal/config"
)

// The port for phones of an isolated node does not close the local access.
func TestLocalDevelopmentWithPhonePort(t *testing.T) {
	r := httptest.NewRequest("GET", "http://localhost:5173/api/tasks", nil)
	r.RemoteAddr = "[::1]:1234"
	if !localDevelopment(r, config.Config{Listen: "127.0.0.1:8081", MeshPort: 40000, Isolated: true}) {
		t.Fatal("isolated node refused the local identity")
	}
}

func TestLocalDevelopmentAccess(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*http.Request, *config.Config)
	}{
		{"vite", nil},
		{"remote", func(r *http.Request, _ *config.Config) { r.RemoteAddr = "192.0.2.1:1234" }},
		{"public listener", func(_ *http.Request, c *config.Config) { c.Listen = "0.0.0.0:8081" }},
		{"mesh", func(_ *http.Request, c *config.Config) { c.MeshPort = 7710 }},
		{"phone listener", func(r *http.Request, c *config.Config) {
			c.MeshPort, c.Isolated, r.TLS = 7710, true, &tls.ConnectionState{}
			r.Header.Set("Origin", "https://localhost:5173")
		}},
		{"public origin", func(_ *http.Request, c *config.Config) { c.PublicOrigin = "http://localhost:5173" }},
		{"forwarded", func(r *http.Request, _ *config.Config) { r.Header.Set("X-Forwarded-For", "192.0.2.1") }},
		{"foreign host", func(r *http.Request, _ *config.Config) { r.Host = "example.org:5173"; r.Header.Del("Origin") }},
		{"foreign origin", func(r *http.Request, _ *config.Config) { r.Header.Set("Origin", "https://example.org") }},
		{"mcp", func(r *http.Request, _ *config.Config) { r.URL.Path = "/mcp" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := config.Config{Listen: "127.0.0.1:8081"}
			r := httptest.NewRequest("POST", "http://localhost:5173/api/tasks", nil)
			r.RemoteAddr = "[::1]:1234"
			r.Header.Set("Origin", "http://localhost:5173")
			want := http.StatusNoContent
			if tc.change != nil {
				tc.change(r, &cfg)
				want = http.StatusUnauthorized
			}
			w := httptest.NewRecorder()
			Middleware(nil, cfg, "")(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if Actor(r.Context()) != "local-dev" || !Allowed(r.Context(), "admin") {
					t.Error("missing development identity")
				}
				w.WriteHeader(http.StatusNoContent)
			})).ServeHTTP(w, r)
			if w.Code != want {
				t.Fatalf("got %d, want %d", w.Code, want)
			}
		})
	}
}
