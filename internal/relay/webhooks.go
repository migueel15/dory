package relay

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
)

const rotationGrace = 24 * time.Hour

func webhookName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > 100 {
		return "", apperr.New(apperr.Invalid, "Pon un nombre de entre 1 y 100 caracteres")
	}
	return name, nil
}

func (s *Service) webhook(ctx context.Context, id string) (data.RelayWebhook, error) {
	h, err := s.opts.Store.RelayWebhooks().Get(ctx, id)
	if errors.Is(err, data.ErrNotFound) {
		return h, apperr.New(apperr.NotFound, "Ese webhook no existe")
	}
	return h, err
}

// CreateWebhook adds a public entry and returns its secret once.
func (s *Service) CreateWebhook(ctx context.Context, in WebhookInput) (WebhookSecret, error) {
	var out WebhookSecret
	r, err := s.configured(ctx)
	if err != nil {
		return out, err
	}
	name, err := webhookName(in.Name)
	if err != nil {
		return out, err
	}
	if in.Kind == "" {
		in.Kind = KindGeneric
	}
	switch {
	case in.Kind == KindGitHub && (in.Auth == "" || in.Auth == AuthGitHub):
		in.Auth = AuthGitHub
	case in.Kind == KindGeneric && in.Auth == "":
		in.Auth = AuthBearer
	case in.Kind == KindGeneric && (in.Auth == AuthBearer || in.Auth == AuthHMAC):
	default:
		return out, apperr.New(apperr.Invalid, "Tipo de webhook no válido: github usa su firma; generic usa bearer o hmac")
	}
	if len(in.Repo) > 300 {
		return out, apperr.New(apperr.Invalid, "El repositorio es demasiado largo")
	}
	if err := s.ensureNode(ctx); err != nil {
		return out, err
	}
	s.write.Lock()
	defer s.write.Unlock()
	id, value := randomHex(16), newToken("dory_whsec_")
	copies, err := s.sealFor(ctx, id, []secret{{Value: value}})
	if err != nil {
		return out, err
	}
	h, err := s.opts.Store.RelayWebhooks().Create(ctx, data.RelayWebhook{ID: id, Name: name, Kind: in.Kind, Auth: in.Auth,
		Repo: strings.TrimSpace(in.Repo), SealedSecrets: copies, Enabled: 1})
	if err != nil {
		return out, err
	}
	s.Changed("relay_webhook")
	return WebhookSecret{Webhook: webhookView(r, h), Secret: value}, nil
}

// UpdateWebhook renames, enables or disables an entry.
func (s *Service) UpdateWebhook(ctx context.Context, id string, name *string, enabled *bool) error {
	if _, err := s.webhook(ctx, id); err != nil {
		return err
	}
	fields := data.Fields{}
	if name != nil {
		v, err := webhookName(*name)
		if err != nil {
			return err
		}
		fields["name"] = v
	}
	if enabled != nil {
		fields["enabled"] = 0
		if *enabled {
			fields["enabled"] = 1
		}
	}
	if _, err := s.opts.Store.RelayWebhooks().Patch(ctx, id, fields); err != nil {
		return err
	}
	s.Changed("relay_webhook")
	return nil
}

// DeleteWebhook archives an entry; the owner removes it from the Worker.
func (s *Service) DeleteWebhook(ctx context.Context, id string) error {
	h, err := s.webhook(ctx, id)
	if err != nil {
		return err
	}
	if err := s.opts.Store.RelayWebhooks().Archive(ctx, id); err != nil {
		return err
	}
	s.Changed("relay_webhook")
	if s.OnDelete != nil && h.ExternalID != "" {
		s.OnDelete(ctx, h)
	}
	return nil
}

// Rotate creates a new secret. The previous one is accepted for 24 hours
// unless revokeNow.
func (s *Service) Rotate(ctx context.Context, id string, revokeNow bool) (WebhookSecret, error) {
	var out WebhookSecret
	r, err := s.configured(ctx)
	if err != nil {
		return out, err
	}
	s.write.Lock()
	defer s.write.Unlock()
	h, err := s.webhook(ctx, id)
	if err != nil {
		return out, err
	}
	value := newToken("dory_whsec_")
	secrets := []secret{{Value: value}}
	if !revokeNow {
		old, ok, err := s.ownSecrets(ctx, h)
		if err != nil {
			return out, err
		}
		if !ok {
			return out, apperr.New(apperr.Conflict, "Este nodo no tiene el secreto actual: rota revocando el anterior o hazlo desde otro nodo")
		}
		expires := time.Now().UTC().Add(rotationGrace)
		for _, k := range old {
			if k.ExpiresAt == nil {
				secrets = append(secrets, secret{Value: k.Value, ExpiresAt: &expires})
			}
		}
	}
	copies, err := s.sealFor(ctx, id, secrets)
	if err != nil {
		return out, err
	}
	h, err = s.opts.Store.RelayWebhooks().Patch(ctx, id, data.Fields{"sealed_secrets": json.RawMessage(copies)})
	if err != nil {
		return out, err
	}
	s.Changed("relay_webhook")
	if s.OnRotate != nil && h.ExternalID != "" {
		s.OnRotate(ctx, h, webhookView(r, h).URL, value)
	}
	return WebhookSecret{Webhook: webhookView(r, h), Secret: value}, nil
}

// testRequest builds a signed delivery marked as a test.
func testRequest(auth, value string, at time.Time) (http.Header, []byte) {
	nonce := randomHex(16)
	body, _ := json.Marshal(map[string]string{"zen": "dory test", "nonce": nonce})
	h := http.Header{}
	h.Set("Content-Type", "application/json")
	h.Set("X-Dory-Test", "1")
	switch auth {
	case AuthGitHub:
		h.Set("X-GitHub-Event", "ping")
		h.Set("X-GitHub-Delivery", nonce)
		h.Set("X-Hub-Signature-256", sign(value, body))
	case AuthBearer:
		h.Set("Authorization", "Bearer "+value)
		h.Set("Idempotency-Key", nonce)
	case AuthHMAC:
		ts := strconv.FormatInt(at.Unix(), 10)
		h.Set("X-Dory-Timestamp", ts)
		h.Set("X-Dory-Signature", sign(value, []byte(ts+"."), body))
		h.Set("Idempotency-Key", nonce)
	}
	return h, body
}

// Test sends a delivery through the public address.
func (s *Service) Test(ctx context.Context, id string) (TestResult, error) {
	var out TestResult
	r, err := s.configured(ctx)
	if err != nil {
		return out, err
	}
	if !s.allowed(r.URL) {
		return out, apperr.New(apperr.Unavailable, "Esta instancia no puede contactar con el relay")
	}
	h, err := s.webhook(ctx, id)
	if err != nil {
		return out, err
	}
	secrets, ok, err := s.ownSecrets(ctx, h)
	if err != nil {
		return out, err
	}
	current := slices.IndexFunc(secrets, func(k secret) bool { return k.ExpiresAt == nil })
	if !ok || current < 0 {
		return out, apperr.New(apperr.Conflict, "Este nodo no tiene el secreto del webhook: pruébalo desde otro nodo o rótalo")
	}
	header, body := testRequest(h.Auth, secrets[current].Value, time.Now())
	c := client{http: s.http, url: r.URL}
	status, err := c.do(ctx, http.MethodPost, "/h/"+h.ID, header, body, &out)
	if err != nil {
		message := "No se pudo entregar la prueba: revisa la conexión con el relay"
		switch status {
		case http.StatusUnauthorized:
			message = "El relay rechazó la firma: espera a que se sincronice el secreto y reintenta"
		case http.StatusNotFound:
			message = "El relay no tiene activo este webhook: actívalo o espera a que el propietario lo sincronice"
		case http.StatusTooManyRequests:
			message = "El relay ha alcanzado un límite: espera o amplía los límites"
		}
		return out, apperr.Wrap(apperr.Upstream, err, message)
	}
	out.Status = "pending"
	kick(s.kickFetch)
	return out, nil
}

// History merges the relay history with what this node rejected or received.
func (s *Service) History(ctx context.Context, webhook string) (History, error) {
	mine, err := s.local.history(ctx, webhook, 200)
	if err != nil {
		return History{}, err
	}
	s.mu.Lock()
	status := s.status
	s.mu.Unlock()
	if c, ok, err := s.target(ctx); err == nil && ok {
		if fresh, err := s.refresh(ctx, c); err == nil {
			status = fresh
		}
	} else if r, err := s.relay(ctx); err == nil && r != nil && r.OwnerNode == s.opts.Node && s.allowed(r.URL) {
		var admin adminCredential
		if ok, err := s.local.credential(ctx, credAdmin, &admin); err == nil && ok && admin.URL == r.URL {
			if fresh, err := s.refresh(ctx, client{http: s.http, url: r.URL, token: admin.Token}); err == nil {
				status = fresh
			}
		}
	}
	if status == nil {
		return History{Events: mine}, nil
	}
	byID := map[string]HistoryItem{}
	for _, h := range mine {
		byID[h.ID] = h
	}
	out := []HistoryItem{}
	for _, h := range status.History {
		if webhook != "" && h.WebhookID != webhook {
			continue
		}
		if m, ok := byID[h.ID]; ok && m.Status == "rejected" {
			h.Status, h.Reason = m.Status, m.Reason
		}
		out = append(out, h)
	}
	return History{Events: out}, nil
}
