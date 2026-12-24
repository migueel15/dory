package github

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"

	"github.com/migueel15/dory/internal/apperr"
)

// ErrHookDenied means the session cannot manage the webhooks of a repository.
var ErrHookDenied = apperr.New(apperr.Forbidden, "github: no permission to manage repository webhooks")

// hookError drops the answer body, which may echo the request and its secret.
func hookError(err error) error {
	var se *StatusError
	if !errors.As(err, &se) {
		return err
	}
	if se.Code == http.StatusForbidden || se.Code == http.StatusNotFound {
		return ErrHookDenied
	}
	return apperr.Newf(apperr.Upstream, "github: webhook request returned %d", se.Code)
}

func hookBody(target, secret string, events []string) map[string]any {
	return map[string]any{"active": true, "events": events, "config": map[string]any{
		"url": target, "content_type": "json", "secret": secret, "insecure_ssl": "0"}}
}

// EnsureHook creates the webhook of target, or updates the one that already
// has that address, and returns its id.
func (c *Client) EnsureHook(ctx context.Context, repo, target, secret string, events []string) (string, error) {
	raw, err := c.requestJSON(ctx, http.MethodGet, "/repos/"+repo+"/hooks?per_page=100", nil)
	if err != nil {
		return "", hookError(err)
	}
	var hooks []struct {
		ID     int64 `json:"id"`
		Config struct {
			URL string `json:"url"`
		} `json:"config"`
	}
	if err := json.Unmarshal(raw, &hooks); err != nil {
		return "", err
	}
	for _, h := range hooks {
		if h.Config.URL == target {
			id := strconv.FormatInt(h.ID, 10)
			return id, c.UpdateHook(ctx, repo, id, target, secret, events)
		}
	}
	body := hookBody(target, secret, events)
	body["name"] = "web"
	if raw, err = c.requestJSON(ctx, http.MethodPost, "/repos/"+repo+"/hooks", body); err != nil {
		return "", hookError(err)
	}
	var created struct {
		ID int64 `json:"id"`
	}
	if err := json.Unmarshal(raw, &created); err != nil || created.ID == 0 {
		return "", apperr.New(apperr.Upstream, "github: invalid webhook answer")
	}
	return strconv.FormatInt(created.ID, 10), nil
}

// UpdateHook replaces the address, secret and events of a webhook.
func (c *Client) UpdateHook(ctx context.Context, repo, id, target, secret string, events []string) error {
	if _, err := strconv.ParseInt(id, 10, 64); err != nil {
		return fmt.Errorf("github: invalid webhook id")
	}
	_, err := c.requestJSON(ctx, http.MethodPatch, "/repos/"+repo+"/hooks/"+id, hookBody(target, secret, events))
	return hookError(err)
}

// DeleteHook removes a webhook; one already gone is not an error.
func (c *Client) DeleteHook(ctx context.Context, repo, id string) error {
	if _, err := strconv.ParseInt(id, 10, 64); err != nil {
		return fmt.Errorf("github: invalid webhook id")
	}
	_, err := c.requestJSON(ctx, http.MethodDelete, "/repos/"+repo+"/hooks/"+id, nil)
	var se *StatusError
	if errors.As(err, &se) && se.Code == http.StatusNotFound {
		return nil
	}
	return hookError(err)
}
