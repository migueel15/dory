package github

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestFinalState(t *testing.T) {
	cases := []struct {
		state         string
		draft, merged bool
		want          string
	}{
		{"open", false, false, "open"},
		{"open", true, false, "draft"},
		{"closed", false, true, "merged"},
		{"closed", false, false, "closed"},
	}
	for _, c := range cases {
		if got := finalState(c.state, c.draft, c.merged); got != c.want {
			t.Errorf("%+v: got %s", c, got)
		}
	}
}

func TestPollRepoETag(t *testing.T) {
	var polls atomic.Int32
	t.Cleanup(func() { states.Delete("o/r#7"); states.Delete("o/r#feat/x") })
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		poll := polls.Add(1)
		if poll == 1 {
			w.Header().Set("ETag", `"v1"`)
			w.Write([]byte(`[{"number":7,"state":"open","draft":true,"updated_at":"a","head":{"ref":"feat/x"}}]`))
			return
		}
		if tag := r.Header.Get("If-None-Match"); tag != `"v1"` {
			t.Errorf("poll %d: If-None-Match = %q", poll, tag)
		}
		if poll == 2 {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", `"v2"`)
		w.Write([]byte(`[{"number":7,"state":"open","draft":false,"updated_at":"b","head":{"ref":"feat/x"}}]`))
	}))
	defer srv.Close()
	c := New(nil, NewAuth(t.TempDir()+"/token", func(context.Context) string { return "t" }))
	c.Base = srv.URL
	ctx := context.Background()
	if changed, _, err := c.pollRepo(ctx, "o/r"); err != nil || changed {
		t.Fatalf("first poll: %v %v", changed, err)
	}
	if changed, _, err := c.pollRepo(ctx, "o/r"); err != nil || changed {
		t.Fatalf("304 poll: %v %v", changed, err)
	}
	if changed, _, err := c.pollRepo(ctx, "o/r"); err != nil || !changed {
		t.Fatalf("changed poll: %v %v", changed, err)
	}
	if e, ok := states.Load("o/r#feat/x"); !ok || e.(stateEntry).ref.State != "open" {
		t.Fatalf("branch state: %+v", e)
	}
}

func TestHasPendingCIAndFingerprint(t *testing.T) {
	idle := []Pull{{Number: 1, CI: "SUCCESS", CIPassed: 3}}
	if hasPendingCI(idle) {
		t.Fatal("expected no pending CI")
	}
	running := []Pull{{Number: 1, CI: "PENDING", CIPassed: 2, CIPending: 1}}
	if !hasPendingCI(running) {
		t.Fatal("expected pending CI")
	}
	if ciFingerprint(idle) == ciFingerprint(running) {
		t.Fatal("expected different CI fingerprints")
	}
}
