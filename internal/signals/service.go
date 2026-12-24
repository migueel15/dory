package signals

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/github"
	"github.com/migueel15/dory/internal/relay"
)

const (
	tick         = 5 * time.Second
	pollRunning  = 30 * time.Second
	pollIdle     = time.Minute
	pollRelayed  = 5 * time.Minute
	confirmAfter = 20 * time.Second
	// settled is how old the last check must be to trust a success at once.
	settled    = time.Minute
	debounce   = 2 * time.Second
	maxBackoff = 15 * time.Minute
)

// Options configure the service of one node.
type Options struct {
	GitHub *github.Client
	Relay  *relay.Service
	DB     *sql.DB // local database, holds signal_cursors
	// Poll is false in isolated instances without a GitHub simulator.
	Poll      bool
	Sink      Sink
	Interests func(ctx context.Context) ([]Interest, error)
	Changed   func()
}

// hooks is the part of the relay used here.
type hooks interface {
	Configured(ctx context.Context) bool
	Webhooks(ctx context.Context) ([]data.RelayWebhook, error)
	WebhookURL(ctx context.Context, id string) (string, error)
	SetInterests(ctx context.Context, ids []string) error
	CreateWebhook(ctx context.Context, in relay.WebhookInput) (relay.WebhookSecret, error)
	DeleteWebhook(ctx context.Context, id string) error
	Rotate(ctx context.Context, id string, revokeNow bool) (relay.WebhookSecret, error)
	Secret(ctx context.Context, id string) (string, bool, error)
	SetExternalID(ctx context.Context, id, external string) error
}

// Service is the source of events of one node.
type Service struct {
	opts  Options
	relay hooks
	now   func() time.Time
	wake  chan struct{}

	// run serializes the polling cycles and guards the fields below it.
	run      sync.Mutex
	feeds    map[string]time.Time // repo -> last poll
	declared []string
	haveSent bool
	blocked  time.Time // GitHub rate limit
	backoff  time.Duration

	mu        sync.Mutex
	connected bool
	force     bool
	targets   map[string]*target
	cache     map[string]cached
	repoErr   map[string]string // ConnectRepo and rotation failures
	syncErr   map[string]string
	lastSync  map[string]time.Time
}

// New prepares the service; Start runs it.
func New(o Options) *Service {
	s := &Service{opts: o, now: time.Now, wake: make(chan struct{}, 1), force: true,
		feeds: map[string]time.Time{}, targets: map[string]*target{}, cache: map[string]cached{},
		repoErr: map[string]string{}, syncErr: map[string]string{}, lastSync: map[string]time.Time{}}
	if o.Relay != nil {
		s.relay = o.Relay
	}
	return s
}

// Start hooks the relay, so call it before relay.Start, and polls until ctx
// ends.
func (s *Service) Start(ctx context.Context) {
	if r := s.opts.Relay; r != nil {
		r.OnEvent, r.OnStatus, r.OnRotate, r.OnDelete = s.onEvent, s.onStatus, s.onRotate, s.onDelete
	}
	go func() {
		ticker := time.NewTicker(tick)
		defer ticker.Stop()
		for {
			if err := s.cycle(ctx); err != nil && ctx.Err() == nil {
				log.Printf("signals: %v", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			case <-s.wake:
				select {
				case <-ctx.Done():
					return
				case <-time.After(debounce):
				}
			}
		}
	}()
}

func (s *Service) kick() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// InterestsChanged reevaluates the interests now.
func (s *Service) InterestsChanged() {
	s.mu.Lock()
	s.force = true
	s.mu.Unlock()
	s.kick()
}

// Refresh is the refresh asked by the user.
func (s *Service) Refresh(ctx context.Context) error {
	s.mu.Lock()
	s.force = true
	s.mu.Unlock()
	return s.cycle(ctx)
}

func (s *Service) onStatus(connected bool) {
	s.mu.Lock()
	s.connected = connected
	if connected {
		s.force = true
	}
	s.mu.Unlock()
	s.kick()
}

func (s *Service) emit(ctx context.Context, e Event) error {
	if s.opts.Sink == nil {
		return nil
	}
	return s.opts.Sink(ctx, e)
}

func (s *Service) notify() {
	if s.opts.Changed != nil {
		s.opts.Changed()
	}
}

func (s *Service) load(ctx context.Context, key string) (string, bool, error) {
	var v string
	err := s.opts.DB.QueryRowContext(ctx, `SELECT value FROM signal_cursors WHERE key = ?`, key).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	return v, err == nil, err
}

func (s *Service) save(ctx context.Context, key, value string) error {
	_, err := s.opts.DB.ExecContext(ctx, `INSERT INTO signal_cursors(key, value, updated_at) VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
		key, value, s.now().UTC().Format(time.RFC3339Nano))
	return err
}

func (s *Service) webhooks(ctx context.Context) []data.RelayWebhook {
	if s.relay == nil {
		return nil
	}
	list, err := s.relay.Webhooks(ctx)
	if err != nil {
		log.Printf("signals: webhooks: %v", err)
	}
	return list
}

// repoHook is the single relay webhook of a repository.
func repoHook(list []data.RelayWebhook, repo string) (data.RelayWebhook, bool) {
	var found data.RelayWebhook
	ok := false
	for _, h := range list {
		if h.Kind != relay.KindGitHub || !strings.EqualFold(h.Repo, repo) {
			continue
		}
		// Prefer the one with a hook in GitHub, then the oldest.
		if !ok || h.ExternalID != "" && found.ExternalID == "" ||
			(h.ExternalID != "") == (found.ExternalID != "") && h.CreatedAt < found.CreatedAt {
			found, ok = h, true
		}
	}
	return found, ok
}

// relayed reports whether deliveries of repo are reaching this node.
func (s *Service) relayed(ctx context.Context, list []data.RelayWebhook, repo string) bool {
	s.mu.Lock()
	connected := s.connected
	s.mu.Unlock()
	h, ok := repoHook(list, repo)
	if !connected || !ok || h.Enabled == 0 {
		return false
	}
	if h.ExternalID != "" {
		return true
	}
	_, delivered, err := s.load(ctx, "hooked:"+h.ID)
	return err == nil && delivered
}

// declare tells the relay which webhooks this node wants while it is offline.
func (s *Service) declare(ctx context.Context, interests []Interest, list []data.RelayWebhook) {
	if s.relay == nil {
		return
	}
	ids := []string{}
	for _, i := range interests {
		if i.WebhookID != "" {
			ids = append(ids, i.WebhookID)
		}
		if i.Repo != "" {
			if h, ok := repoHook(list, i.Repo); ok {
				ids = append(ids, h.ID)
			}
		}
	}
	slices.Sort(ids)
	ids = slices.Compact(ids)
	if s.haveSent && slices.Equal(ids, s.declared) {
		return
	}
	if err := s.relay.SetInterests(ctx, ids); err != nil {
		log.Printf("signals: relay interests: %v", err)
		return
	}
	s.declared, s.haveSent = ids, true
}

// Delivery tells how the events of a repository or webhook arrive.
func (s *Service) Delivery(ctx context.Context, repo, webhookID string) string {
	list := s.webhooks(ctx)
	if webhookID != "" {
		for _, h := range list {
			if h.ID == webhookID && h.Enabled != 0 {
				return "relay"
			}
		}
		return "unavailable"
	}
	if s.relayed(ctx, list, repo) {
		return "relay"
	}
	if s.opts.Poll && s.opts.GitHub != nil && s.opts.GitHub.Configured(ctx) {
		return "poll"
	}
	return "unavailable"
}
