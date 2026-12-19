package opencode

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/migueel15/dory/internal/harness"
)

// The turn ends with the answer still in the inbox. Cancelling succeeds either
// way, so only the message with its id tells whether the agent took it.
func TestAsyncAnswerIsReconciledByID(t *testing.T) {
	for name, x := range map[string]struct {
		consumed bool
		want     harness.DeliveryStatus
	}{
		"taken between the inbox and the cancel": {true, harness.DeliveryAdmitted},
		"withdrawn":                              {false, harness.DeliveryNotAdmitted},
	} {
		s := &openCodeSession{session: "s", done: make(chan struct{})}
		var cancelled atomic.Bool
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.Method + " " + r.URL.Path {
			case "POST /api/session/s/prompt":
				var body struct {
					ID, Text, Delivery string
					Resume             *bool
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.ID != "msg_d" ||
					body.Text != "a" || body.Delivery != "steer" || body.Resume == nil || *body.Resume {
					t.Errorf("%s: unexpected prompt %+v (decode error %v)", name, body, err)
				}
				close(s.done)
				_, _ = io.WriteString(w, `{"data":{}}`)
			case "DELETE /api/session/s/inbox/msg_d":
				cancelled.Store(true)
				w.WriteHeader(http.StatusNoContent)
			case "GET /api/session/s/inbox":
				if cancelled.Load() {
					_, _ = io.WriteString(w, `{"data":[]}`)
				} else {
					_, _ = io.WriteString(w, `{"data":[{"id":"msg_d"}]}`)
				}
			case "GET /api/session/s/message/msg_d":
				if x.consumed && cancelled.Load() {
					_, _ = io.WriteString(w, `{"data":{}}`)
				} else {
					w.WriteHeader(http.StatusNotFound)
				}
			default:
				t.Errorf("%s: unexpected request %s %s", name, r.Method, r.URL.Path)
				w.WriteHeader(http.StatusBadRequest)
			}
		}))
		s.api = &openCodeAPI{base: srv.URL}
		if got := s.DeliverAsyncAnswer(t.Context(), harness.AsyncAnswer{DeliveryID: "d", Text: "a"}); got != x.want {
			t.Errorf("%s: %v", name, got)
		}
		srv.Close()
	}
}
