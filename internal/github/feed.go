package github

import (
	"context"
	"net/url"
	"slices"
	"strings"
	"time"
)

const simToken = "dory-dev-github"

// UseSimulator points an isolated instance at a local stand-in of GitHub. The
// real token is never sent. Only loopback HTTP addresses are accepted.
func (c *Client) UseSimulator(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" || u.User != nil {
		return false
	}
	if h := u.Hostname(); h != "127.0.0.1" && h != "localhost" && h != "::1" {
		return false
	}
	c.Base, c.simToken, c.ReadOnly = strings.TrimRight(raw, "/"), simToken, false
	return true
}

// Response is a conditional read. NotModified answers cost no rate limit.
type Response struct {
	Body        []byte
	ETag        string
	NotModified bool
	RetryAfter  time.Duration
}

// Read is a REST GET with If-None-Match.
func (c *Client) Read(ctx context.Context, path, etag string) (Response, error) {
	if !c.Configured(ctx) {
		return Response{}, ErrUnconfigured
	}
	r, err := c.getTagged(ctx, path, "application/vnd.github+json", etag)
	return Response{Body: r.body, ETag: r.etag, NotModified: r.notModified, RetryAfter: r.retryAfter}, err
}

// Repositories are the followed repositories as owner/name, sorted.
func (c *Client) Repositories(ctx context.Context) ([]string, error) {
	all, err := c.repos(ctx)
	if err != nil {
		return nil, err
	}
	out := []string{}
	for name := range unique(all) {
		out = append(out, name)
	}
	slices.Sort(out)
	return out, nil
}

// Touch asks the watcher to refresh the caches of a repository soon.
func (c *Client) Touch(repo string) {
	c.mu.Lock()
	if c.stale == nil {
		c.stale = map[string]bool{}
	}
	c.stale[strings.ToLower(repo)] = true
	c.mu.Unlock()
	c.Kick()
}
