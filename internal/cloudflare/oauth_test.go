package cloudflare

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
)

func testFlow(t *testing.T) (*OAuth, string, chan error) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"access_token":"tok","token_type":"bearer"}`)
	}))
	t.Cleanup(srv.Close)
	o := NewOAuth("id", Endpoints{AuthURL: srv.URL, TokenURL: srv.URL}, srv.Client())
	o.addr = "127.0.0.1:0"
	t.Cleanup(o.Cancel)
	results := make(chan error, 2)
	raw, err := o.Begin(context.Background(), func(_ string, err error) { results <- err })
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(raw)
	if err != nil || u.Query().Get("code_challenge_method") != "S256" {
		t.Fatal(raw, err)
	}
	return o, u.Query().Get("state"), results
}

func wait(t *testing.T, results chan error) error {
	select {
	case err := <-results:
		return err
	case <-time.After(5 * time.Second):
		t.Fatal("done was not called")
		return nil
	}
}

func TestStateInvalidAndRepeated(t *testing.T) {
	o, state, results := testFlow(t)
	ctx := context.Background()
	if err := o.CompleteURL(ctx, RedirectURI+"?code=c&state=bad"); !errors.Is(err, errState) {
		t.Fatal(err)
	}
	good := RedirectURI + "?code=c&state=" + state
	if err := o.CompleteURL(ctx, good); err != nil {
		t.Fatal(err)
	}
	if err := wait(t, results); err != nil {
		t.Fatal(err)
	}
	if err := o.CompleteURL(ctx, good); !errors.Is(err, errState) {
		t.Fatal(err)
	}
}

func TestDenied(t *testing.T) {
	o, state, results := testFlow(t)
	err := o.CompleteURL(context.Background(), RedirectURI+"?error=access_denied&state="+state)
	if !errors.Is(err, ErrDenied) || !errors.Is(wait(t, results), ErrDenied) {
		t.Fatal(err)
	}
}
