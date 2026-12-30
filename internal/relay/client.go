package relay

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	requestTimeout = 30 * time.Second
	// maxResponse bounds a page of envelopes (the Worker answers up to 8 MiB).
	maxResponse = 16 << 20
)

// httpError is a non successful answer of the relay. Code is the Worker's
// short error name; it never carries request data.
type httpError struct {
	Status int
	Code   string
}

func (e *httpError) Error() string { return fmt.Sprintf("relay: HTTP %d %s", e.Status, e.Code) }

type relayStatus struct {
	Version  string          `json:"version"`
	Pending  int             `json:"pending"`
	Webhooks []webhookStatus `json:"webhooks"`
	History  []HistoryItem   `json:"history"`
	Nodes    []struct {
		ID        string `json:"id"`
		Connected bool   `json:"connected"`
	} `json:"nodes"`
}

type webhookStatus struct {
	ID          string     `json:"id"`
	Pending     int        `json:"pending"`
	Received    int        `json:"received"`
	Rejected    int        `json:"rejected"`
	Expired     int        `json:"expired"`
	Overflowed  int        `json:"overflowed"`
	LastEventAt *time.Time `json:"last_event_at"`
}

type configNode struct {
	ID        string `json:"id"`
	PublicKey string `json:"public_key"`
	TokenHash string `json:"token_hash"`
}

type configWebhook struct {
	ID      string   `json:"id"`
	Kind    string   `json:"kind"`
	Auth    string   `json:"auth"`
	Secrets []secret `json:"secrets"`
	Enabled bool     `json:"enabled"`
}

type relayConfig struct {
	Nodes     []configNode    `json:"nodes"`
	Webhooks  []configWebhook `json:"webhooks"`
	OwnerNode string          `json:"owner_node"`
	Limits    Limits          `json:"limits"`
}

// client talks to the Worker with one credential.
type client struct {
	http  *http.Client
	url   string
	token string
	node  string
}

// noRedirect copies c so a credential is never sent to another address.
func noRedirect(c *http.Client) *http.Client {
	var out http.Client
	if c != nil {
		out = *c
	}
	out.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &out
}

func (c client) header() http.Header {
	h := http.Header{}
	if c.token != "" {
		h.Set("Authorization", "Bearer "+c.token)
	}
	if c.node != "" {
		h.Set("X-Dory-Node", c.node)
	}
	return h
}

func (c client) do(ctx context.Context, method, path string, header http.Header, body []byte, out any) (int, error) {
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, c.url+path, bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	for name, values := range header {
		req.Header[name] = values
	}
	res, err := c.http.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxResponse))
	if err != nil {
		return 0, err
	}
	if res.StatusCode < 200 || res.StatusCode > 299 {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(raw, &e)
		return res.StatusCode, &httpError{Status: res.StatusCode, Code: e.Error}
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			return res.StatusCode, fmt.Errorf("relay: invalid response: %w", err)
		}
	}
	return res.StatusCode, nil
}

func (c client) json(ctx context.Context, method, path string, in, out any) error {
	var body []byte
	header := c.header()
	if in != nil {
		var err error
		if body, err = json.Marshal(in); err != nil {
			return err
		}
		header.Set("Content-Type", "application/json")
	}
	_, err := c.do(ctx, method, path, header, body, out)
	return err
}

// healthy reports whether the deployed Worker already answers with version.
func (c client) healthy(ctx context.Context, version string) error {
	var h struct {
		OK       bool   `json:"ok"`
		Protocol int    `json:"protocol"`
		Version  string `json:"version"`
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if _, err := c.do(ctx, http.MethodGet, "/health", nil, nil, &h); err != nil {
		return err
	}
	if !h.OK || h.Protocol != Protocol || h.Version != version {
		return fmt.Errorf("relay: unexpected health answer")
	}
	return nil
}

func loopback(host string) bool {
	ip := net.ParseIP(host)
	return host == "localhost" || ip != nil && ip.IsLoopback()
}

// simulatorURL accepts only http://127.0.0.1:<port>.
func simulatorURL(raw string) (string, bool) {
	u, err := url.Parse(strings.TrimSuffix(strings.TrimSpace(raw), "/"))
	if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" {
		return "", false
	}
	return u.String(), true
}
