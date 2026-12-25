// Package cloudflare deploys the user's personal relay Worker into their own
// Cloudflare account (ADR-069). Tokens live only in memory and are never logged.
package cloudflare

import (
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

// RedirectURI is the loopback callback registered in the OAuth client.
// Cloudflare requires an exact match, so the port is fixed.
const RedirectURI = "http://127.0.0.1:8977/oauth/callback"

var (
	// ErrNotOwned reports a Worker that lacks the tags proving Dory created it.
	ErrNotOwned = errors.New("cloudflare: the Worker exists and is not owned by this relay")
	// ErrNeedsOnboarding reports an account that must finish its Workers setup
	// or verify its email in the Cloudflare dashboard.
	ErrNeedsOnboarding = errors.New("cloudflare: the account must finish Workers onboarding or verify its email")
	// ErrDenied reports that the user rejected the consent screen.
	ErrDenied = errors.New("cloudflare: authorization denied")
	// ErrUnauthorized reports a missing, expired or insufficient token.
	ErrUnauthorized = errors.New("cloudflare: unauthorized")
)

// Endpoints are the OAuth and API URLs.
type Endpoints struct{ AuthURL, TokenURL, RevokeURL, APIURL string }

// DefaultEndpoints returns Cloudflare's production URLs.
func DefaultEndpoints() Endpoints {
	return Endpoints{
		AuthURL:   "https://dash.cloudflare.com/oauth2/auth",
		TokenURL:  "https://dash.cloudflare.com/oauth2/token",
		RevokeURL: "https://dash.cloudflare.com/oauth2/revoke",
		APIURL:    "https://api.cloudflare.com/client/v4",
	}
}

// clientID is the OAuth client of Dory. It is public, not a secret; a fork sets
// its own with -ldflags "-X github.com/migueel15/dory/internal/cloudflare.clientID=...".
var clientID = "08c19e4656515873e4ef30dbc15804e7"

// ClientID returns the configured OAuth client id, or "" when there is none.
func ClientID() string {
	if v := strings.TrimSpace(os.Getenv("DORY_CLOUDFLARE_CLIENT_ID")); v != "" {
		return v
	}
	return clientID
}

const (
	requestTimeout = 30 * time.Second
	maxResponse    = 8 << 20
)

var errTooLarge = errors.New("cloudflare: response too large")

// boundedClient copies c, adding a timeout, a response size limit and no
// redirect following.
func boundedClient(c *http.Client) *http.Client {
	var out http.Client
	if c != nil {
		out = *c
	}
	if out.Timeout == 0 || out.Timeout > requestTimeout {
		out.Timeout = requestTimeout
	}
	base := out.Transport
	if base == nil {
		base = http.DefaultTransport
	}
	out.Transport = limitTransport{base}
	out.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &out
}

type limitTransport struct{ base http.RoundTripper }

func (t limitTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	res, err := t.base.RoundTrip(r)
	if err != nil {
		return nil, err
	}
	res.Body = &limitBody{ReadCloser: res.Body, left: maxResponse}
	return res, nil
}

type limitBody struct {
	io.ReadCloser
	left int
}

func (b *limitBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if b.left -= n; b.left < 0 {
		return 0, errTooLarge
	}
	return n, err
}
