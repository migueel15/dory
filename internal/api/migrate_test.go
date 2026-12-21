package api

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/migueel15/dory/internal/auth"
)

func TestThreadOwnershipDisagreement(t *testing.T) {
	s := &Server{}
	req := httptest.NewRequest(http.MethodGet, "/api/threads/example", nil)
	req = req.WithContext(auth.AsPeer(req.Context(), "origin"))
	w := httptest.NewRecorder()
	s.forwardThread(w, req, "origin")
	if w.Code != http.StatusConflict {
		t.Fatalf("expected ownership conflict, got %d: %s", w.Code, w.Body.String())
	}
}
