package cloudflare

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"unicode"
)

// API error codes, as handled by Wrangler and the Workers error reference.
const (
	codeNotFound          = 10007 // script or workers.dev subdomain not found
	codeSubdomainTaken    = 10031
	codeEmailUnverified   = 10034
	codeSubdomainRequired = 10063 // first upload on an account without subdomain
)

const (
	maxMessage      = 200
	maxAccountPages = 20
)

// APIError is a failed API call. It never contains the token.
type APIError struct {
	Status  int
	Code    int
	Message string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("cloudflare: API error (HTTP %d, code %d): %s", e.Status, e.Code, e.Message)
}

// Unwrap maps the failure to the package sentinels.
func (e *APIError) Unwrap() error {
	switch {
	case e.Code == codeEmailUnverified:
		return ErrNeedsOnboarding
	case e.Status == http.StatusUnauthorized || e.Status == http.StatusForbidden:
		return ErrUnauthorized
	}
	return nil
}

func hasCode(err error, code int) bool {
	var e *APIError
	return errors.As(err, &e) && e.Code == code
}

// clip bounds remote text and drops control characters.
func clip(s string, limit int) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, s)
	if r := []rune(s); len(r) > limit {
		return string(r[:limit])
	}
	return s
}

// Client calls the Cloudflare API with a bearer token.
type Client struct {
	apiURL, token string
	http          *http.Client
}

// NewClient returns a client for the API at apiURL.
func NewClient(apiURL, token string, c *http.Client) *Client {
	return &Client{apiURL: strings.TrimRight(apiURL, "/"), token: token, http: boundedClient(c)}
}

type envelope struct {
	Success bool            `json:"success"`
	Result  json.RawMessage `json:"result"`
	Errors  []struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"errors"`
	ResultInfo struct {
		TotalPages int `json:"total_pages"`
	} `json:"result_info"`
}

// call sends one request and decodes result into out when it is not nil.
func (c *Client) call(ctx context.Context, method, path, contentType string, body []byte, out any) (envelope, error) {
	var env envelope
	req, err := http.NewRequestWithContext(ctx, method, c.apiURL+path, bytes.NewReader(body))
	if err != nil {
		return env, errors.New("cloudflare: invalid API request")
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return env, fmt.Errorf("cloudflare: request failed: %w", err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		return env, fmt.Errorf("cloudflare: read response: %w", err)
	}
	ok := res.StatusCode >= 200 && res.StatusCode < 300
	if ok && len(raw) == 0 && out == nil {
		return env, nil
	}
	decodeErr := json.Unmarshal(raw, &env)
	if !ok || decodeErr != nil || !env.Success {
		apiErr := &APIError{Status: res.StatusCode, Message: "unexpected response"}
		if len(env.Errors) > 0 {
			msg := env.Errors[0].Message
			if c.token != "" {
				msg = strings.ReplaceAll(msg, c.token, "[redacted]")
			}
			apiErr.Code, apiErr.Message = env.Errors[0].Code, clip(msg, maxMessage)
		}
		return env, apiErr
	}
	if out != nil {
		if err := json.Unmarshal(env.Result, out); err != nil {
			return env, errors.New("cloudflare: unexpected result")
		}
	}
	return env, nil
}

func (c *Client) json(ctx context.Context, method, path string, in, out any) error {
	body, err := json.Marshal(in)
	if err != nil {
		return err
	}
	_, err = c.call(ctx, method, path, "application/json", body, out)
	return err
}

// Account is a Cloudflare account the token can reach.
type Account struct{ ID, Name string }

// Accounts lists the reachable accounts.
func (c *Client) Accounts(ctx context.Context) ([]Account, error) {
	var out []Account
	for page := 1; page <= maxAccountPages; page++ {
		var batch []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		}
		env, err := c.call(ctx, http.MethodGet, fmt.Sprintf("/accounts?per_page=50&page=%d", page), "", nil, &batch)
		if err != nil {
			return nil, err
		}
		for _, a := range batch {
			out = append(out, Account{ID: a.ID, Name: a.Name})
		}
		if len(batch) == 0 || page >= env.ResultInfo.TotalPages {
			break
		}
	}
	return out, nil
}

func accountPath(account string) string {
	return "/accounts/" + url.PathEscape(account) + "/workers"
}
