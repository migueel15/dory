package relay

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/cloudflare"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

// fakeRelay stands in for the Worker.
type fakeRelay struct {
	mu      sync.Mutex
	config  relayConfig
	events  []Envelope
	acked   []string
	failAck bool
	failPut bool
	// stale is how many administration requests still reach the previous
	// deployment, which rejects the new credential.
	stale int
}

func (f *fakeRelay) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	// Like the simulator, the relay lives under /workers/<script>.
	path := r.URL.Path
	if rest, ok := strings.CutPrefix(path, "/workers/"); ok {
		_, path, _ = strings.Cut(rest, "/")
		path = "/" + path
	}
	if strings.HasPrefix(path, "/admin/") && f.stale > 0 {
		f.stale--
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	switch path {
	case "/admin/status":
		_ = json.NewEncoder(w).Encode(relayStatus{Version: "1"})
	case "/health":
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "protocol": 1, "version": "1"})
	case "/admin/config":
		if f.failPut {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&f.config)
	case "/node/events":
		pending := []Envelope{}
		for _, e := range f.events {
			if !slices.Contains(f.acked, e.ID) {
				pending = append(pending, e)
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"events": pending, "more": false})
	case "/node/ack":
		if f.failAck {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		var in struct{ IDs []string }
		_ = json.NewDecoder(r.Body).Decode(&in)
		f.acked = append(f.acked, in.IDs...)
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

// fakeCloud authorizes at once and records deployments and revocations.
type fakeCloud struct {
	mu       sync.Mutex
	accounts []cloudflare.Account
	deployed []string
	revoked  int
	manual   bool // wait for CompleteURL
	done     func(string, error)
}

func (f *fakeCloud) Begin(_ context.Context, done func(string, error)) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.done = done; !f.manual {
		go done("token", nil)
	}
	return "https://example.test/auth", nil
}
func (f *fakeCloud) CompleteURL(context.Context, string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	go f.done("token", nil)
	return nil
}
func (f *fakeCloud) Cancel() {}
func (f *fakeCloud) Revoke(context.Context, string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.revoked++
	return nil
}
func (f *fakeCloud) Accounts(context.Context) ([]cloudflare.Account, error) { return f.accounts, nil }
func (f *fakeCloud) Deploy(_ context.Context, _ string, s cloudflare.Script, _ func(string)) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.deployed = append(f.deployed, s.Name)
	return "https://ignored.workers.dev", nil
}
func (f *fakeCloud) Delete(context.Context, string, string, []string) error { return nil }

type fixture struct {
	service *Service
	store   *data.Store
	relay   *fakeRelay
	cloud   *fakeCloud
	options Options
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	dir := t.TempDir()
	db, err := localdb.Open(t.Context(), filepath.Join(dir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{store: data.New(db, log), relay: &fakeRelay{},
		cloud: &fakeCloud{accounts: []cloudflare.Account{{ID: "a1", Name: "Uno"}}}}
	server := httptest.NewServer(f.relay)
	t.Cleanup(server.Close)
	f.options = Options{Store: f.store, DataDir: dir, Node: log.Node(), NodeName: "test", Isolated: true, SimURL: server.URL}
	f.service = f.newService(t)
	return f
}

// newService simulates a restart of the node over the same data.
func (f *fixture) newService(t *testing.T) *Service {
	t.Helper()
	s, err := New(f.options)
	if err != nil {
		t.Fatal(err)
	}
	s.oauth = f.cloud
	s.cloud = func(string) cloudAPI { return f.cloud }
	return s
}

func (f *fixture) setup(t *testing.T, action string) Setup {
	t.Helper()
	if _, err := f.service.BeginSetup(t.Context(), action, ""); err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		v, err := f.service.View(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if v.Setup != nil && (v.Setup.State == SetupDone || v.Setup.State == SetupFailed) {
			return *v.Setup
		}
	}
	t.Fatal("setup did not finish")
	return Setup{}
}

// deliver queues a signed delivery for this node.
func (f *fixture) deliver(t *testing.T, id, webhook, value string) {
	t.Helper()
	row, err := f.service.nodeRow(t.Context(), f.options.Node)
	if err != nil || row == nil {
		t.Fatal("node not linked", err)
	}
	body := []byte(`{}`)
	e := sealEnvelope(t, f.options.Node, row.PublicKey, id, webhook,
		map[string]string{"x-hub-signature-256": sign(value, body)}, body)
	f.relay.mu.Lock()
	f.relay.events = append(f.relay.events, e)
	f.relay.mu.Unlock()
}

func (f *fixture) fetch(t *testing.T, s *Service) error {
	t.Helper()
	c, ok, err := s.target(t.Context())
	if err != nil || !ok {
		t.Fatal("nothing to receive", err)
	}
	return s.fetch(t.Context(), c)
}

func TestSetupRetryReusesScript(t *testing.T) {
	f := newFixture(t)
	f.relay.failPut = true
	if got := f.setup(t, ActionCreate); got.State != SetupFailed {
		t.Fatalf("state = %s", got.State)
	}
	f.relay.failPut = false
	if got := f.setup(t, ActionCreate); got.State != SetupDone {
		t.Fatalf("state = %s %s", got.State, got.Error)
	}
	if len(f.cloud.deployed) != 2 || f.cloud.deployed[0] != f.cloud.deployed[1] {
		t.Fatalf("deployed = %v", f.cloud.deployed)
	}
	if f.cloud.revoked != 2 {
		t.Fatalf("revoked = %d", f.cloud.revoked)
	}
}

// An update that keeps the version finds the previous deployment healthy, but
// that one does not accept the new credential yet.
func TestUpdateWaitsForNewCredential(t *testing.T) {
	previous := healthDelay
	healthDelay = time.Millisecond
	t.Cleanup(func() { healthDelay = previous })
	f := newFixture(t)
	if got := f.setup(t, ActionCreate); got.State != SetupDone {
		t.Fatalf("state = %s %s", got.State, got.Error)
	}
	f.relay.mu.Lock()
	f.relay.stale = 3
	f.relay.mu.Unlock()
	if got := f.setup(t, ActionUpdate); got.State != SetupDone {
		t.Fatalf("state = %s %s", got.State, got.Error)
	}
}

func TestReceive(t *testing.T) {
	f := newFixture(t)
	f.setup(t, ActionCreate)
	hook, err := f.service.CreateWebhook(t.Context(), WebhookInput{Name: "repo", Kind: KindGitHub})
	if err != nil {
		t.Fatal(err)
	}
	f.deliver(t, "good", hook.Webhook.ID, hook.Secret)
	f.deliver(t, "bad", hook.Webhook.ID, "wrong")

	// Restart before the acknowledgement: stored once, acknowledged later.
	f.relay.failAck = true
	if err := f.fetch(t, f.service); err == nil {
		t.Fatal("expected the acknowledgement to fail")
	}
	f.relay.failAck = false
	restarted := f.newService(t)
	if err := f.fetch(t, restarted); err != nil {
		t.Fatal(err)
	}
	if len(f.relay.acked) != 2 {
		t.Fatalf("acked = %v", f.relay.acked)
	}
	var seen []string
	fail := true
	restarted.OnEvent = func(_ context.Context, e Event) error {
		if fail {
			return errors.New("later")
		}
		seen = append(seen, e.ID)
		return nil
	}
	if err := restarted.dispatch(t.Context()); err != nil {
		t.Fatal(err)
	}
	fail = false
	for range 2 {
		if err := restarted.dispatch(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	if !slices.Equal(seen, []string{"good"}) {
		t.Fatalf("processed = %v", seen)
	}
}

func TestRotationAndRevocation(t *testing.T) {
	f := newFixture(t)
	f.setup(t, ActionCreate)
	hook, err := f.service.CreateWebhook(t.Context(), WebhookInput{Name: "x", Kind: KindGeneric})
	if err != nil {
		t.Fatal(err)
	}
	relay, err := f.service.configured(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	secrets := func() int {
		t.Helper()
		if err := f.service.push(t.Context(), relay); err != nil {
			t.Fatal(err)
		}
		f.relay.mu.Lock()
		defer f.relay.mu.Unlock()
		return len(f.relay.config.Webhooks[0].Secrets)
	}
	if _, err := f.service.Rotate(t.Context(), hook.Webhook.ID, false); err != nil {
		t.Fatal(err)
	}
	if got := secrets(); got != 2 {
		t.Fatalf("after rotation = %d secrets", got)
	}
	if _, err := f.service.Rotate(t.Context(), hook.Webhook.ID, true); err != nil {
		t.Fatal(err)
	}
	if got := secrets(); got != 1 {
		t.Fatalf("after revoking = %d secrets", got)
	}

	other, err := f.store.RelayNodes().Create(t.Context(), data.RelayNode{NodeID: "other", TokenHash: hashHex("t"),
		PublicKey: func() string { row, _ := f.service.nodeRow(t.Context(), f.options.Node); return row.PublicKey }()})
	if err != nil {
		t.Fatal(err)
	}
	secrets()
	if len(f.relay.config.Nodes) != 2 {
		t.Fatalf("nodes = %d", len(f.relay.config.Nodes))
	}
	if err := f.service.Revoke(t.Context(), other.NodeID); err != nil {
		t.Fatal(err)
	}
	secrets()
	h, err := f.service.webhook(t.Context(), hook.Webhook.ID)
	if err != nil {
		t.Fatal(err)
	}
	copies := map[string]sealed{}
	_ = json.Unmarshal(h.SealedSecrets, &copies)
	if _, ok := copies["other"]; ok || len(f.relay.config.Nodes) != 1 {
		t.Fatal("revoked node still receives secrets")
	}
	if err := f.service.Revoke(t.Context(), f.options.Node); err == nil {
		t.Fatal("revoked the owner")
	}
}

func TestIsolatedWithoutSimulator(t *testing.T) {
	f := newFixture(t)
	f.options.SimURL = ""
	s, err := New(f.options)
	if err != nil {
		t.Fatal(err)
	}
	if s.clientID != "" || s.allowed("https://x.workers.dev") || s.allowed("http://127.0.0.1:1") {
		t.Fatal("an isolated instance must not contact a relay")
	}
}
