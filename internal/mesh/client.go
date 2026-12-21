package mesh

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/mesh/peerapi"
	"github.com/migueel15/dory/internal/outbox"
	"github.com/migueel15/dory/internal/runtime"
	"github.com/migueel15/dory/internal/update"
)

// ErrUnreachable is returned when the mesh cannot reach a peer.
var ErrUnreachable = apperr.New(apperr.Unreachable, "the environment is not reachable")

// Client calls the APIs of paired nodes.
type Client struct{ mesh *Mesh }

func (m *Mesh) Client() *Client { return &Client{mesh: m} }

// Sync waits for both directions of replication before a thread changes hands.
func (c *Client) Sync(ctx context.Context, node string) error {
	if c == nil || c.mesh == nil {
		return ErrUnreachable
	}
	ok, err := c.mesh.sync(ctx, node)
	if err != nil {
		return err
	}
	if !ok {
		return ErrUnreachable
	}
	return nil
}

// Call exchanges JSON with the peer's API over its authenticated transport.
func (c *Client) Call(ctx context.Context, node, method, path string, in, out any) error {
	if c == nil || c.mesh == nil {
		return unreachable(nil)
	}
	peer, err := c.mesh.peer(ctx, node)
	if err != nil || peer.address == "" {
		return unreachable(err)
	}
	var body io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}
	// Paths under the peer prefix are peer routes themselves; everything else
	// goes through the proxy into the API of the owner node.
	target := proxyPrefix + path
	if strings.HasPrefix(path, peerPrefix+"/") {
		target = path
	}
	req, err := http.NewRequestWithContext(ctx, method, "https://"+peer.address+target, body)
	if err != nil {
		return err
	}
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	httpClient := peer.client()
	if deadline, ok := ctx.Deadline(); ok && time.Until(deadline) > httpClient.Timeout {
		httpClient.Timeout = 0
		tr := peer.transport.Clone()
		tr.ResponseHeaderTimeout = 0
		defer tr.CloseIdleConnections()
		httpClient.Transport = tr
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return unreachable(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		if err != nil {
			return unreachable(err)
		}
		var envelope apperr.Body
		if json.Unmarshal(raw, &envelope) == nil && envelope.Error.Code != "" {
			return &apperr.Error{Code: envelope.Error.Code, Message: envelope.Error.Message, Params: envelope.Error.Params}
		}
		return apperr.Newf(apperr.Unreachable, "the environment answered %d", resp.StatusCode)
	}
	if out == nil {
		if _, err := io.Copy(io.Discard, resp.Body); err != nil {
			return unreachable(err)
		}
		return nil
	}
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return unreachable(err)
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("invalid response: %w", err)
	}
	return nil
}

func unreachable(cause error) error {
	return apperr.Wrap(ErrUnreachable.Code, cause, ErrUnreachable.Message)
}

func (c *Client) CreateThread(ctx context.Context, node string, in peerapi.CreateThreadRequest) (peerapi.CreateThreadResponse, error) {
	var out peerapi.CreateThreadResponse
	err := c.Call(ctx, node, http.MethodPost, "/api/threads", in, &out)
	return out, err
}

func (c *Client) ArchiveThread(ctx context.Context, node, thread string, keepWorktree bool) error {
	in := struct {
		Action       string `json:"action"`
		KeepWorktree bool   `json:"keep_worktree,omitempty"`
	}{Action: "archive", KeepWorktree: keepWorktree}
	return c.Call(ctx, node, http.MethodPost, "/api/threads/"+url.PathEscape(thread)+"/actions", in, nil)
}

func (c *Client) SendMessage(ctx context.Context, node, thread string, in peerapi.SendMessageRequest) error {
	return c.Call(ctx, node, http.MethodPost, "/api/threads/"+url.PathEscape(thread)+"/messages", in, nil)
}

func (c *Client) InterruptThread(ctx context.Context, node, thread string) error {
	return c.Call(ctx, node, http.MethodPost, "/api/threads/"+url.PathEscape(thread)+"/interrupt", nil, nil)
}

func (c *Client) CompleteDelegation(ctx context.Context, node string, outcome runtime.Outcome) error {
	return c.Call(ctx, node, http.MethodPost, "/api/threads/"+url.PathEscape(outcome.ParentThreadID)+"/delegations/complete", outcome, nil)
}

// Deliver sends a delivery of the outbox to node, mapping each kind to its
// typed call. The delivery id travels in the payload so the receiver applies
// it once.
func (c *Client) Deliver(ctx context.Context, node, kind, id string, payload json.RawMessage) error {
	switch kind {
	case runtime.DelegationComplete:
		var outcome runtime.Outcome
		if err := json.Unmarshal(payload, &outcome); err != nil {
			return outbox.Permanent(err)
		}
		outcome.DeliveryID = id
		return retryable(c.CompleteDelegation(ctx, node, outcome))
	}
	return outbox.Permanent(fmt.Errorf("unknown delivery kind %q", kind))
}

// retryable keeps err as is when sending again can fix it and marks it
// permanent when the peer refused it: the 4xx answers, except those that
// depend on timing (not found yet, conflict, too many requests).
func retryable(err error) error {
	e := apperr.As(err)
	if e == nil || e.Code == apperr.Unreachable {
		return err
	}
	switch status := apperr.HTTPStatus(e.Code); {
	case status < 400 || status >= 500, status == http.StatusNotFound, status == http.StatusConflict, status == http.StatusTooManyRequests:
		return err
	}
	return outbox.Permanent(err)
}

func (c *Client) UpdateStatus(ctx context.Context, node string, fresh bool) (update.Status, error) {
	var out update.Status
	path := "/api/nodes/" + url.PathEscape(node) + "/update"
	if fresh {
		path += "?fresh=1"
	}
	err := c.Call(ctx, node, http.MethodGet, path, nil, &out)
	return out, err
}

func (c *Client) StartUpdate(ctx context.Context, node string, opts update.Options) (update.Status, error) {
	var out update.Status
	err := c.Call(ctx, node, http.MethodPost, "/api/nodes/"+url.PathEscape(node)+"/update", opts, &out)
	return out, err
}

// FetchBlob asks all connected peers in parallel for a content-addressed blob
// by SHA-256 and returns the first successful response.
func (c *Client) FetchBlob(ctx context.Context, sha256Hex string) ([]byte, error) {
	if c == nil || c.mesh == nil {
		return nil, data.ErrNotFound.Msgf("blob %q", sha256Hex)
	}
	peers, err := c.mesh.Peers(ctx)
	if err != nil {
		return nil, err
	}
	var targets []Peer
	for _, p := range peers {
		if p.Connected && !p.Revoked && !p.Disabled && !p.Incompatible && p.Address != "" {
			targets = append(targets, p)
		}
	}
	if len(targets) == 0 {
		return nil, data.ErrNotFound.Msgf("blob %q", sha256Hex)
	}
	reqCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	type result struct {
		raw []byte
		err error
	}
	ch := make(chan result, len(targets))
	for _, p := range targets {
		go func(nodeID string) {
			raw, err := c.getBytes(reqCtx, nodeID, "/api/blobs/"+url.PathEscape(sha256Hex))
			ch <- result{raw: raw, err: err}
		}(p.ID)
	}
	for range targets {
		res := <-ch
		if res.err == nil && len(res.raw) > 0 {
			cancel()
			return res.raw, nil
		}
	}
	return nil, data.ErrNotFound.Msgf("blob %q", sha256Hex)
}

func (c *Client) getBytes(ctx context.Context, node, path string) ([]byte, error) {
	peer, err := c.mesh.peer(ctx, node)
	if err != nil || peer.address == "" {
		return nil, unreachable(err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://"+peer.address+proxyPrefix+path, nil)
	if err != nil {
		return nil, err
	}
	resp, err := peer.client().Do(req)
	if err != nil {
		return nil, unreachable(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, resp.Body)
		if resp.StatusCode == http.StatusNotFound {
			return nil, data.ErrNotFound
		}
		return nil, apperr.Newf(apperr.Unreachable, "the environment answered %d", resp.StatusCode)
	}
	return io.ReadAll(resp.Body)
}
