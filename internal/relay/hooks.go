package relay

import (
	"context"

	"github.com/migueel15/dory/internal/data"
)

// Webhooks lists the active entries of the relay, none without one.
func (s *Service) Webhooks(ctx context.Context) ([]data.RelayWebhook, error) {
	r, err := s.relay(ctx)
	if err != nil || r == nil {
		return nil, err
	}
	return s.opts.Store.RelayWebhooks().ListAll(ctx, data.Filter{})
}

// WebhookURL is the public address of an entry.
func (s *Service) WebhookURL(ctx context.Context, id string) (string, error) {
	r, err := s.configured(ctx)
	if err != nil {
		return "", err
	}
	return r.URL + "/h/" + id, nil
}

// Configured reports whether the mesh has a relay.
func (s *Service) Configured(ctx context.Context) bool {
	r, err := s.relay(ctx)
	return err == nil && r != nil
}

// Secret returns the current secret of a webhook, if this node can read it.
// It must only travel to the service that signs the deliveries.
func (s *Service) Secret(ctx context.Context, id string) (string, bool, error) {
	h, err := s.webhook(ctx, id)
	if err != nil {
		return "", false, err
	}
	secrets, ok, err := s.ownSecrets(ctx, h)
	if err != nil || !ok {
		return "", false, err
	}
	for _, k := range secrets {
		if k.ExpiresAt == nil {
			return k.Value, true, nil
		}
	}
	return "", false, nil
}

// SetExternalID records the hook created for a webhook in another service.
func (s *Service) SetExternalID(ctx context.Context, id, external string) error {
	if _, err := s.opts.Store.RelayWebhooks().Patch(ctx, id, data.Fields{"external_id": external}); err != nil {
		return err
	}
	s.Changed("relay_webhook")
	return nil
}
