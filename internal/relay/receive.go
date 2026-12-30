package relay

import (
	"context"
	"crypto/ecdh"
	"errors"
	"log"
	"net/http"
	"slices"
	"time"

	"github.com/coder/websocket"

	"github.com/migueel15/dory/internal/data"
)

const (
	pollEvery = time.Minute
	keepEvery = 7 * 24 * time.Hour
)

// target returns the client of this node, if it has to receive.
func (s *Service) target(ctx context.Context) (client, bool, error) {
	r, err := s.relay(ctx)
	if err != nil || r == nil || !s.allowed(r.URL) || s.disconnected(ctx) {
		return client{}, false, err
	}
	row, err := s.nodeRow(ctx, s.opts.Node)
	if err != nil || row == nil || row.ArchivedAt != nil || row.RevokedAt != nil {
		return client{}, false, err
	}
	c, ok, err := s.nodeCredential(ctx)
	if err != nil || !ok {
		return client{}, false, err
	}
	return client{http: s.http, url: r.URL, token: c.Token, node: s.opts.Node}, true, nil
}

// contact records the result of a request of this node.
func (s *Service) contact(err error) {
	message := ""
	var he *httpError
	switch {
	case errors.As(err, &he) && he.Status == http.StatusUnauthorized:
		message = "El relay todavía no reconoce este nodo; el propietario debe sincronizarlo"
	case err != nil:
		message = "No se puede contactar con el relay"
	}
	s.mu.Lock()
	changed := s.lastError != message
	s.lastError = message
	if err == nil {
		changed = changed || s.lastContact.IsZero()
		s.lastContact = time.Now().UTC()
	}
	s.mu.Unlock()
	if changed {
		s.notify()
	}
}

func (s *Service) fetchLoop(ctx context.Context) {
	ticker := time.NewTicker(pollEvery)
	defer ticker.Stop()
	for {
		if c, ok, err := s.target(ctx); err != nil {
			log.Printf("relay: %v", err)
		} else if ok {
			err = s.fetch(ctx, c)
			s.contact(err)
			if err != nil {
				log.Printf("relay: fetch: %v", err)
			} else if _, err := s.refresh(ctx, c); err != nil {
				log.Printf("relay: status: %v", err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-s.kickFetch:
		}
	}
}

// refresh reads the counters and history of the relay.
func (s *Service) refresh(ctx context.Context, c client) (*relayStatus, error) {
	path := "/node/status"
	if c.node == "" {
		path = "/admin/status"
	}
	var status relayStatus
	if err := c.json(ctx, http.MethodGet, path, nil, &status); err != nil {
		return nil, err
	}
	s.mu.Lock()
	previous := s.status
	s.status = &status
	s.mu.Unlock()
	if previous == nil || previous.Pending != status.Pending || !slices.Equal(historyKeys(previous), historyKeys(&status)) {
		s.notify()
	}
	return &status, nil
}

func historyKeys(s *relayStatus) []string {
	out := make([]string, len(s.History))
	for i, h := range s.History {
		out[i] = h.ID + h.Status
	}
	return out
}

// fetch downloads, stores and acknowledges the pending deliveries.
func (s *Service) fetch(ctx context.Context, c client) error {
	cred, ok, err := s.nodeCredential(ctx)
	if err != nil || !ok {
		return err
	}
	key, err := ecdh.P256().NewPrivateKey(cred.PrivateKey)
	if err != nil {
		return err
	}
	for range 100 {
		var page struct {
			Events []Envelope `json:"events"`
			More   bool       `json:"more"`
		}
		if err := c.json(ctx, http.MethodGet, "/node/events?limit=20", nil, &page); err != nil {
			return err
		}
		ids := []string{}
		for _, e := range page.Events {
			done, err := s.accept(ctx, key, e)
			if err != nil {
				return err
			}
			if done {
				ids = append(ids, e.ID)
			}
		}
		if len(ids) == 0 {
			return nil
		}
		if err := c.json(ctx, http.MethodPost, "/node/ack", map[string]any{"ids": ids}, nil); err != nil {
			return err
		}
		if !page.More {
			return nil
		}
	}
	return nil
}

// accept stores one delivery and reports whether it can be acknowledged. It
// stays pending while the mesh has not brought its webhook or secret yet.
func (s *Service) accept(ctx context.Context, key *ecdh.PrivateKey, e Envelope) (bool, error) {
	if seen, err := s.local.hasEvent(ctx, e.ID); err != nil || seen {
		return seen, err
	}
	reject := func(reason string) (bool, error) {
		log.Printf("relay: event %s of webhook %s rejected: %s", e.ID, e.WebhookID, reason)
		return true, s.local.reject(ctx, e, reason)
	}
	rows, err := s.opts.Store.RelayWebhooks().List(ctx, data.Filter{Fields: map[string]any{"id": e.WebhookID}, IncludeArchived: true})
	if err != nil || len(rows) == 0 {
		return false, err
	}
	hook := rows[0]
	if hook.ArchivedAt != nil {
		return reject("El webhook se eliminó")
	}
	p, body, err := openEnvelope(key, s.opts.Node, e)
	if err != nil {
		return reject("No se pudo descifrar")
	}
	secrets, ok, err := s.ownSecrets(ctx, hook)
	if err != nil || !ok {
		return false, err
	}
	if !verify(hook.Auth, secrets, p.Headers, body, e.ReceivedAt) {
		return reject("Firma no válida")
	}
	delete(p.Headers, "authorization")
	err = s.local.storeEvent(ctx, Event{ID: e.ID, WebhookID: hook.ID, Kind: hook.Kind, Repo: hook.Repo,
		ContentType: p.ContentType, Headers: p.Headers, Body: body, Test: p.Headers["x-dory-test"] == "1", ReceivedAt: e.ReceivedAt})
	if err != nil {
		return false, err
	}
	kick(s.kickDispatch)
	s.notify()
	return true, nil
}

// SetInterests declares the webhooks this node wants; it is sent again on
// every reconnection.
func (s *Service) SetInterests(ctx context.Context, webhookIDs []string) error {
	s.mu.Lock()
	s.interests = append([]string{}, webhookIDs...)
	connected := s.connected
	s.mu.Unlock()
	if !connected {
		return nil
	}
	c, ok, err := s.target(ctx)
	if err != nil || !ok {
		return err
	}
	return s.sendInterests(ctx, c)
}

func (s *Service) sendInterests(ctx context.Context, c client) error {
	s.mu.Lock()
	ids := append([]string{}, s.interests...)
	s.mu.Unlock()
	return c.json(ctx, http.MethodPut, "/node/interests", map[string]any{"webhooks": ids}, nil)
}

func (s *Service) setConnected(connected bool) {
	s.mu.Lock()
	changed := s.connected != connected
	s.connected = connected
	s.mu.Unlock()
	if changed {
		if s.OnStatus != nil {
			s.OnStatus(connected)
		}
		s.notify()
	}
}

// socketLoop keeps the outgoing WebSocket that announces new deliveries.
func (s *Service) socketLoop(ctx context.Context) {
	delay := time.Duration(0)
	for {
		c, ok, err := s.target(ctx)
		if err == nil && ok {
			started := time.Now()
			err = s.listen(ctx, c)
			s.setConnected(false)
			if time.Since(started) > pollEvery {
				delay = 0
			}
		}
		wait := pollEvery
		if ok {
			delay = min(max(delay*2, time.Second), pollEvery)
			wait = jitter(delay)
		}
		if err != nil && ctx.Err() == nil {
			log.Printf("relay: connection: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-s.kickSocket:
		case <-time.After(wait):
		}
	}
}

// listen reads notices until the connection drops or the target changes.
func (s *Service) listen(ctx context.Context, c client) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	dialCtx, dialCancel := context.WithTimeout(ctx, requestTimeout)
	defer dialCancel()
	conn, _, err := websocket.Dial(dialCtx, c.url+"/node/connect", &websocket.DialOptions{HTTPClient: c.http, HTTPHeader: c.header()})
	if err != nil {
		return err
	}
	defer conn.CloseNow()
	s.setConnected(true)
	if err := s.sendInterests(ctx, c); err != nil {
		log.Printf("relay: interests: %v", err)
	}
	kick(s.kickFetch)
	read := make(chan error, 1)
	go func() {
		for {
			if _, _, err := conn.Read(ctx); err != nil {
				read <- err
				return
			}
			kick(s.kickFetch)
		}
	}()
	// A ping notices dead connections behind a silent network change.
	ping := time.NewTicker(pollEvery)
	defer ping.Stop()
	for {
		select {
		case err := <-read:
			return err
		case <-ping.C:
			pingCtx, done := context.WithTimeout(ctx, requestTimeout)
			err := conn.Ping(pingCtx)
			done()
			if err != nil {
				return err
			}
		case <-s.kickSocket:
			next, ok, err := s.target(ctx)
			if err != nil || !ok || next.url != c.url || next.token != c.token {
				return err
			}
		}
	}
}

func (s *Service) dispatchLoop(ctx context.Context) {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		if err := s.dispatch(ctx); err != nil && ctx.Err() == nil {
			log.Printf("relay: dispatch: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-s.kickDispatch:
		}
	}
}

// dispatch hands the unprocessed events to OnEvent and purges the old ones.
func (s *Service) dispatch(ctx context.Context) error {
	if err := s.local.purge(ctx, time.Now().Add(-keepEvery)); err != nil {
		return err
	}
	if s.OnEvent == nil {
		return nil
	}
	events, err := s.local.pending(ctx, 100)
	if err != nil {
		return err
	}
	for _, e := range events {
		if err := s.OnEvent(ctx, e); err != nil {
			log.Printf("relay: event %s will be retried: %v", e.ID, err)
			continue
		}
		if err := s.local.processed(ctx, e.ID); err != nil {
			return err
		}
	}
	return nil
}
