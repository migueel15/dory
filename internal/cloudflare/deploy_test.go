package cloudflare

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

type fakeAPI struct {
	scripts   []remoteScript
	subdomain string
	subErr    int // code returned when registering a subdomain
	failOnce  bool
	uploads   []map[string]any
	deletes   int
}

func (f *fakeAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ok := func(v any) { _ = json.NewEncoder(w).Encode(map[string]any{"success": true, "result": v}) }
	fail := func(status, code int) {
		w.WriteHeader(status)
		fmt.Fprintf(w, `{"success":false,"errors":[{"code":%d,"message":"nope"}]}`, code)
	}
	path := strings.TrimPrefix(r.URL.Path, "/accounts/a/workers")
	switch {
	case r.Method == "GET" && path == "/scripts":
		ok(f.scripts)
	case r.Method == "PUT" && path == "/scripts/relay":
		if f.subdomain == "" {
			fail(400, codeSubdomainRequired)
			return
		}
		var meta map[string]any
		_ = json.Unmarshal([]byte(r.FormValue("metadata")), &meta)
		f.uploads = append(f.uploads, meta)
		tag := ""
		if meta["migrations"] != nil {
			tag = migrationTag
		} else if len(f.scripts) > 0 {
			tag = f.scripts[0].MigrationTag
		}
		f.scripts = []remoteScript{{ID: "relay", Tags: []string{"dory-relay", "dory-mesh-1"}, MigrationTag: tag}}
		ok(nil)
	case r.Method == "GET" && path == "/subdomain":
		if f.subdomain == "" {
			fail(404, codeNotFound)
			return
		}
		ok(subdomainResult{f.subdomain})
	case r.Method == "PUT" && path == "/subdomain":
		if f.subErr != 0 {
			fail(400, f.subErr)
			return
		}
		var in subdomainResult
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &in)
		f.subdomain = in.Subdomain
		ok(in)
	case r.Method == "POST" && path == "/scripts/relay/subdomain":
		if f.failOnce {
			f.failOnce = false
			fail(500, 1)
			return
		}
		ok(nil)
	case r.Method == "DELETE" && path == "/scripts/relay":
		f.deletes++
		f.scripts = nil
		ok(nil)
	default:
		fail(404, 0)
	}
}

func testClient(t *testing.T, f *fakeAPI) *Client {
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	return NewClient(srv.URL, "tok", srv.Client())
}

var relay = Script{Name: "relay", Module: "export default {}", CompatibilityDate: "2026-01-01", ClassName: "Relay", Tags: []string{"dory-relay", "dory-mesh-1"}}

func TestDeployNewThenRetry(t *testing.T) {
	f := &fakeAPI{subdomain: "me", failOnce: true}
	c := testClient(t, f)
	if _, err := c.Deploy(context.Background(), "a", relay, nil); err == nil {
		t.Fatal("expected publish failure")
	}
	var steps []string
	url, err := c.Deploy(context.Background(), "a", relay, func(s string) { steps = append(steps, s) })
	if err != nil || url != "https://relay.me.workers.dev" {
		t.Fatal(url, err)
	}
	if !slices.Equal(steps, []string{"check", "upload", "subdomain", "publish"}) {
		t.Fatal(steps)
	}
	if f.uploads[0]["migrations"] == nil || f.uploads[1]["migrations"] != nil {
		t.Fatal("migration must be sent only once")
	}
}

func TestDeployForeignScript(t *testing.T) {
	f := &fakeAPI{subdomain: "me", scripts: []remoteScript{{ID: "relay", Tags: []string{"dory-relay"}}}}
	c := testClient(t, f)
	if _, err := c.Deploy(context.Background(), "a", relay, nil); !errors.Is(err, ErrNotOwned) || len(f.uploads) != 0 {
		t.Fatal(err)
	}
	if err := c.Delete(context.Background(), "a", "relay", relay.Tags); !errors.Is(err, ErrNotOwned) || f.deletes != 0 {
		t.Fatal(err)
	}
}

func TestDeployWithoutSubdomain(t *testing.T) {
	f := &fakeAPI{}
	url, err := testClient(t, f).Deploy(context.Background(), "a", relay, nil)
	if err != nil || !strings.HasPrefix(url, "https://relay.dory-") {
		t.Fatal(url, err)
	}
	_, err = testClient(t, &fakeAPI{subErr: codeEmailUnverified}).Deploy(context.Background(), "a", relay, nil)
	if !errors.Is(err, ErrNeedsOnboarding) {
		t.Fatal(err)
	}
}

func TestDelete(t *testing.T) {
	f := &fakeAPI{scripts: []remoteScript{{ID: "relay", Tags: relay.Tags}}}
	c := testClient(t, f)
	for range 2 {
		if err := c.Delete(context.Background(), "a", "relay", relay.Tags); err != nil {
			t.Fatal(err)
		}
	}
	if f.deletes != 1 {
		t.Fatal(f.deletes)
	}
}
