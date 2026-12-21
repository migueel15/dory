package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type stubRemote struct {
	calls []struct {
		node   string
		method string
		path   string
	}
}

func (r *stubRemote) Forward(w http.ResponseWriter, req *http.Request, node string) bool {
	r.calls = append(r.calls, struct {
		node   string
		method string
		path   string
	}{node: node, method: req.Method, path: req.URL.Path})
	w.WriteHeader(http.StatusOK)
	return true
}

func TestOwnedForwardsUnreplicatedRemoteThread(t *testing.T) {
	s, _ := newFinishServer(t, Settings{})
	remote := &stubRemote{}
	s.Remote = remote

	mux := http.NewServeMux()
	s.mountThreads(mux)

	const remoteNode = "REMOTE_NODE_1"
	const threadID = "thread-remote-123"
	s.rememberRemoteThread(threadID, remoteNode)

	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/threads/" + threadID + "/attachments", ""},
		{http.MethodPost, "/api/threads/" + threadID + "/messages", `{"text":"hola"}`},
		{http.MethodGet, "/api/threads/" + threadID, ""},
	} {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s %s: status = %d, want 200", tc.method, tc.path, rec.Code)
		}
	}

	if len(remote.calls) != 3 {
		t.Fatalf("forwarded calls = %d, want 3", len(remote.calls))
	}
	for i, c := range remote.calls {
		if c.node != remoteNode {
			t.Fatalf("call %d node = %q, want %q", i, c.node, remoteNode)
		}
	}

	// An unknown thread still returns 404.
	req := httptest.NewRequest(http.MethodGet, "/api/threads/nonexistent", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unknown thread status = %d, want 404", rec.Code)
	}
}
