package relay

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"log"
	mrand "math/rand/v2"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/data"
)

// jitter spreads retries between half and the whole delay.
func jitter(d time.Duration) time.Duration { return d/2 + mrand.N(d/2+1) }

func (s *Service) syncLoop(ctx context.Context) {
	delay := time.Duration(0)
	for {
		err := s.reconcile(ctx)
		wait := time.Minute
		if err != nil {
			delay = min(max(delay*2, 2*time.Second), 5*time.Minute)
			wait = jitter(delay)
			log.Printf("relay: synchronize: %v", err)
		} else {
			delay = 0
		}
		message := ""
		if err != nil {
			message = "No se pudo sincronizar la configuración del relay; se reintentará"
		}
		s.mu.Lock()
		changed := s.syncError != message
		s.syncError = message
		s.mu.Unlock()
		if changed {
			s.notify()
		}
		select {
		case <-ctx.Done():
			return
		case <-s.kickSync:
		case <-time.After(wait):
		}
	}
}

// reconcile publishes this node and, on the owner, updates the Worker.
func (s *Service) reconcile(ctx context.Context) error {
	r, err := s.relay(ctx)
	if err != nil || r == nil || !s.allowed(r.URL) {
		return err
	}
	if err := s.ensureNode(ctx); err != nil {
		return err
	}
	// An update in progress holds the new credential before the relay entity
	// names this node as owner.
	s.mu.Lock()
	deploying := s.setup != nil && s.setup.State == SetupDeploying
	s.mu.Unlock()
	if deploying {
		return nil
	}
	if r.OwnerNode != s.opts.Node {
		s.askOwner(ctx, *r)
		return s.local.deleteCredential(ctx, credAdmin)
	}
	return s.push(ctx, *r)
}

// linkSelf creates or refreshes the entry of this node. A revoked node stays
// revoked.
func (s *Service) linkSelf(ctx context.Context) error {
	s.write.Lock()
	defer s.write.Unlock()
	c, ok, err := s.nodeCredential(ctx)
	if err != nil {
		return err
	}
	if !ok {
		key, err := ecdh.P256().GenerateKey(rand.Reader)
		if err != nil {
			return err
		}
		c = nodeCredential{PrivateKey: key.Bytes(), Token: newToken("dory_node_")}
		if err := s.local.putCredential(ctx, credNode, c); err != nil {
			return err
		}
	}
	key, err := ecdh.P256().NewPrivateKey(c.PrivateKey)
	if err != nil {
		return fmt.Errorf("relay: node key: %w", err)
	}
	public, hash := b64.EncodeToString(key.PublicKey().Bytes()), hashHex(c.Token)
	row, err := s.nodeRow(ctx, s.opts.Node)
	switch {
	case err != nil:
		return err
	case row == nil:
		_, err = s.opts.Store.RelayNodes().Create(ctx, data.RelayNode{NodeID: s.opts.Node, PublicKey: public, TokenHash: hash})
		return err
	case row.ArchivedAt == nil && (row.RevokedAt != nil || row.PublicKey == public && row.TokenHash == hash):
		return nil
	}
	fields := data.Fields{"public_key": public, "token_hash": hash}
	if row.ArchivedAt != nil {
		fields["archived_at"], fields["revoked_at"] = nil, nil
	}
	_, err = s.opts.Store.RelayNodes().Patch(ctx, s.opts.Node, fields)
	return err
}

// ensureNode links this node unless the user disconnected it.
func (s *Service) ensureNode(ctx context.Context) error {
	r, err := s.relay(ctx)
	if err != nil || r == nil || !s.allowed(r.URL) || s.disconnected(ctx) {
		return err
	}
	return s.linkSelf(ctx)
}

// ownSecrets opens the copy of the secrets of a webhook sealed for this node.
// ok is false while there is none it can open.
func (s *Service) ownSecrets(ctx context.Context, h data.RelayWebhook) ([]secret, bool, error) {
	c, ok, err := s.nodeCredential(ctx)
	if err != nil || !ok {
		return nil, false, err
	}
	key, err := ecdh.P256().NewPrivateKey(c.PrivateKey)
	if err != nil {
		return nil, false, err
	}
	copies := map[string]sealed{}
	if err := json.Unmarshal(h.SealedSecrets, &copies); err != nil {
		return nil, false, nil
	}
	own, ok := copies[s.opts.Node]
	if !ok {
		return nil, false, nil
	}
	secrets, err := openSecrets(key, h.ID, s.opts.Node, own)
	if err != nil {
		return nil, false, nil
	}
	return secrets, true, nil
}

// sealFor seals the secrets for every linked node.
func (s *Service) sealFor(ctx context.Context, webhook string, secrets []secret) (json.RawMessage, error) {
	nodes, err := s.activeNodes(ctx)
	if err != nil {
		return nil, err
	}
	copies := map[string]sealed{}
	for _, n := range nodes {
		if copies[n.NodeID], err = sealSecrets(webhook, n.NodeID, n.PublicKey, secrets); err != nil {
			return nil, err
		}
	}
	return json.Marshal(copies)
}

// reseal gives new nodes their copy and drops the ones of unlinked nodes.
func (s *Service) reseal(ctx context.Context, h data.RelayWebhook, secrets []secret, nodes []data.RelayNode) (data.RelayWebhook, error) {
	old := map[string]sealed{}
	_ = json.Unmarshal(h.SealedSecrets, &old)
	next := map[string]sealed{}
	changed := false
	for _, n := range nodes {
		if c, ok := old[n.NodeID]; ok && c.PublicKey == n.PublicKey {
			next[n.NodeID] = c
			continue
		}
		c, err := sealSecrets(h.ID, n.NodeID, n.PublicKey, secrets)
		if err != nil {
			return h, err
		}
		next[n.NodeID], changed = c, true
	}
	if !changed && len(next) == len(old) {
		return h, nil
	}
	raw, err := json.Marshal(next)
	if err != nil {
		return h, err
	}
	return s.opts.Store.RelayWebhooks().Patch(ctx, h.ID, data.Fields{"sealed_secrets": json.RawMessage(raw)})
}

// push replaces the configuration of the Worker when it changed.
func (s *Service) push(ctx context.Context, r data.Relay) error {
	s.write.Lock()
	defer s.write.Unlock()
	var admin adminCredential
	ok, err := s.local.credential(ctx, credAdmin, &admin)
	if err != nil {
		return err
	}
	if !ok || admin.URL != r.URL {
		return fmt.Errorf("relay: no administration credential; make another node the owner")
	}
	nodes, err := s.activeNodes(ctx)
	if err != nil {
		return err
	}
	cfg := relayConfig{Nodes: []configNode{}, Webhooks: []configWebhook{}, OwnerNode: s.opts.Node, Limits: limitsOf(r)}
	for _, n := range nodes {
		cfg.Nodes = append(cfg.Nodes, configNode{ID: n.NodeID, PublicKey: n.PublicKey, TokenHash: n.TokenHash})
	}
	hooks, err := s.opts.Store.RelayWebhooks().ListAll(ctx, data.Filter{})
	if err != nil {
		return err
	}
	slices.SortFunc(hooks, func(a, b data.RelayWebhook) int { return strings.Compare(a.ID, b.ID) })
	synced := map[string]string{}
	for _, h := range hooks {
		secrets, ok, err := s.ownSecrets(ctx, h)
		if err != nil {
			return err
		}
		if !ok {
			log.Printf("relay: webhook %s has no secret this node can open; rotate it", h.ID)
			continue
		}
		if h, err = s.reseal(ctx, h, secrets, nodes); err != nil {
			return err
		}
		valid := slices.DeleteFunc(secrets, func(k secret) bool { return k.ExpiresAt != nil && !time.Now().Before(*k.ExpiresAt) })
		cfg.Webhooks = append(cfg.Webhooks, configWebhook{ID: h.ID, Kind: h.Kind, Auth: h.Auth, Secrets: valid, Enabled: h.Enabled != 0})
		synced[h.ID] = h.UpdatedAt
	}
	raw, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	digest := hashHex(r.URL + "\n" + admin.Token + "\n" + string(raw))
	s.mu.Lock()
	unchanged := s.pushed == digest
	s.mu.Unlock()
	if !unchanged {
		c := client{http: s.http, url: r.URL, token: admin.Token}
		if err := c.json(ctx, http.MethodPut, "/admin/config", cfg, nil); err != nil {
			return err
		}
	}
	s.mu.Lock()
	s.pushed, s.synced = digest, synced
	s.mu.Unlock()
	if !unchanged {
		kick(s.kickFetch)
		s.notify()
	}
	return nil
}
