package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestShutdownControl(t *testing.T) {
	stopped := 0
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusTeapot) })
	h := shutdownControl("secret", func() { stopped++ }, next)
	for _, c := range []struct {
		method, path, auth string
		want, stops        int
	}{
		{http.MethodPost, shutdownPath, "", http.StatusForbidden, 0},
		{http.MethodPost, shutdownPath, "Bearer other", http.StatusForbidden, 0},
		{http.MethodGet, shutdownPath, "Bearer secret", http.StatusForbidden, 0},
		{http.MethodPost, "/api/health", "Bearer secret", http.StatusTeapot, 0},
		{http.MethodPost, shutdownPath, "Bearer secret", http.StatusAccepted, 1},
	} {
		req := httptest.NewRequest(c.method, c.path, nil)
		if c.auth != "" {
			req.Header.Set("Authorization", c.auth)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != c.want || stopped != c.stops {
			t.Errorf("%s %s %q = %d with %d stops, want %d with %d", c.method, c.path, c.auth, rec.Code, stopped, c.want, c.stops)
		}
	}
}
