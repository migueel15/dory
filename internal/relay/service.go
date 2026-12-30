package relay

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/cloudflare"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/relay/worker"
)

// Peer is another node of the mesh, as shown in Settings.
type Peer struct {
	ID        string
	Name      string
	Connected bool
}

// Options configure the service of one node.
type Options struct {
	Store    *data.Store
	DataDir  string
	Node     string
	NodeName string
	// Isolated instances never contact a real relay: only SimURL, when set.
	Isolated bool
	SimURL   string
	Peers    func(context.Context) []Peer
	// Call runs an API call on another node of the mesh.
	Call func(ctx context.Context, node, method, path string, in, out any) error
	// Changed tells the clients to read the relay again.
	Changed func()
}

type oauthFlow interface {
	Begin(ctx context.Context, done func(token string, err error)) (string, error)
	CompleteURL(ctx context.Context, callbackURL string) error
	Cancel()
	Revoke(ctx context.Context, token string) error
}

type cloudAPI interface {
	Accounts(ctx context.Context) ([]cloudflare.Account, error)
	Deploy(ctx context.Context, account string, s cloudflare.Script, step func(string)) (string, error)
	Delete(ctx context.Context, account, name string, tags []string) error
}

type mode int

const (
	modeNormal mode = iota
	modeSimulated
	modeDisabled
)

// Service manages the personal relay from this node.
type Service struct {
	// OnEvent consumes a stored delivery; an error retries it later. OnStatus
	// reports the live connection. Set both before Start.
	OnEvent  func(context.Context, Event) error
	OnStatus func(connected bool)
	// OnRotate receives the new secret of a webhook that was also created in
	// an external service, which must learn it.
	OnRotate func(ctx context.Context, h data.RelayWebhook, url, secret string)
	// OnDelete lets the other service drop its side of a deleted webhook.
	OnDelete func(ctx context.Context, h data.RelayWebhook)

	opts  Options
	local *local
	http  *http.Client
	mode  mode
	sim   string

	clientID string
	oauth    oauthFlow
	cloud    func(token string) cloudAPI

	kickSync, kickFetch, kickSocket, kickDispatch chan struct{}

	// write serializes read-modify-write of the replicated relay entities.
	write sync.Mutex

	mu          sync.Mutex
	ctx         context.Context
	setup       *Setup
	generation  int
	cancelSetup context.CancelFunc
	choose      chan string
	connected   bool
	lastContact time.Time
	lastError   string
	status      *relayStatus
	pushed      string
	synced      map[string]string // webhook id -> updated_at accepted by the Worker
	syncError   string
	interests   []string
	ownerUpdate string // releaseKey the owner can update, "" for none
}

// New prepares the service; Start runs its loops.
func New(o Options) (*Service, error) {
	l, err := newLocal(o.Store.LocalDB(), o.DataDir)
	if err != nil {
		return nil, err
	}
	s := &Service{opts: o, local: l, http: noRedirect(nil), synced: map[string]string{}, ctx: context.Background(),
		kickSync: make(chan struct{}, 1), kickFetch: make(chan struct{}, 1),
		kickSocket: make(chan struct{}, 1), kickDispatch: make(chan struct{}, 1)}
	endpoints := cloudflare.DefaultEndpoints()
	s.clientID = cloudflare.ClientID()
	if o.Isolated {
		sim, ok := simulatorURL(o.SimURL)
		if !ok {
			s.mode, s.clientID = modeDisabled, ""
		} else {
			s.mode, s.sim, s.clientID = modeSimulated, sim, "dory-dev"
			endpoints = cloudflare.Endpoints{AuthURL: sim + "/oauth2/auth", TokenURL: sim + "/oauth2/token",
				RevokeURL: sim + "/oauth2/revoke", APIURL: sim + "/client/v4"}
		}
	}
	s.oauth = cloudflare.NewOAuth(s.clientID, endpoints, nil)
	s.cloud = func(token string) cloudAPI { return cloudflare.NewClient(endpoints.APIURL, token, nil) }
	return s, nil
}

// Start runs the synchronization, reception and dispatch loops until ctx ends.
func (s *Service) Start(ctx context.Context) {
	s.mu.Lock()
	s.ctx = ctx
	s.mu.Unlock()
	go s.dispatchLoop(ctx)
	if s.mode == modeDisabled {
		return
	}
	go s.syncLoop(ctx)
	go s.fetchLoop(ctx)
	go s.socketLoop(ctx)
}

func kick(ch chan struct{}) {
	select {
	case ch <- struct{}{}:
	default:
	}
}

// Changed is called after a relay entity changes, locally or replicated.
func (s *Service) Changed(entity string) {
	if !strings.HasPrefix(entity, "relay") {
		return
	}
	kick(s.kickSync)
	kick(s.kickFetch)
	kick(s.kickSocket)
}

func (s *Service) notify() {
	if s.opts.Changed != nil {
		s.opts.Changed()
	}
}

// allowed reports whether this node may contact a relay at raw.
func (s *Service) allowed(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.User != nil {
		return false
	}
	switch s.mode {
	case modeNormal:
		return u.Scheme == "https"
	case modeSimulated:
		return u.Scheme == "http" && loopback(u.Hostname())
	}
	return false
}

// relay returns the configured relay, or nil.
func (s *Service) relay(ctx context.Context) (*data.Relay, error) {
	r, err := s.opts.Store.Relays().Get(ctx, data.RelayID)
	if errors.Is(err, data.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

func (s *Service) configured(ctx context.Context) (data.Relay, error) {
	r, err := s.relay(ctx)
	if err != nil {
		return data.Relay{}, err
	}
	if r == nil {
		return data.Relay{}, apperr.New(apperr.Conflict, "Todavía no hay un relay: créalo en Ajustes")
	}
	return *r, nil
}

// nodeRow returns the published entry of a node, archived or not, or nil.
func (s *Service) nodeRow(ctx context.Context, node string) (*data.RelayNode, error) {
	rows, err := s.opts.Store.RelayNodes().List(ctx, data.Filter{Fields: map[string]any{"node_id": node}, IncludeArchived: true})
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return &rows[0], nil
}

// activeNodes are the linked nodes, sorted by id.
func (s *Service) activeNodes(ctx context.Context) ([]data.RelayNode, error) {
	rows, err := s.opts.Store.RelayNodes().ListAll(ctx, data.Filter{})
	if err != nil {
		return nil, err
	}
	rows = slices.DeleteFunc(rows, func(n data.RelayNode) bool {
		return n.RevokedAt != nil || n.PublicKey == "" || n.TokenHash == ""
	})
	slices.SortFunc(rows, func(a, b data.RelayNode) int { return strings.Compare(a.NodeID, b.NodeID) })
	return rows, nil
}

func (s *Service) nodeCredential(ctx context.Context) (nodeCredential, bool, error) {
	var c nodeCredential
	ok, err := s.local.credential(ctx, credNode, &c)
	return c, ok, err
}

func (s *Service) disconnected(ctx context.Context) bool {
	v, err := s.local.state(ctx, stateDisconnected)
	return err != nil || v != ""
}

func limitsOf(r data.Relay) Limits {
	l := DefaultLimits()
	_ = json.Unmarshal(r.Limits, &l)
	return l
}

// Limits returns the limits of the relay, the defaults without one.
func (s *Service) Limits(ctx context.Context) (Limits, error) {
	r, err := s.configured(ctx)
	if err != nil {
		return Limits{}, err
	}
	return limitsOf(r), nil
}

// SetLimits validates and stores the limits; the owner applies them.
func (s *Service) SetLimits(ctx context.Context, l Limits) error {
	for _, c := range []struct {
		name            string
		value, min, max int
	}{
		{"la retención (horas)", l.RetentionHours, 1, 720},
		{"los pendientes por webhook", l.PendingPerWebhook, 1, 10000},
		{"los pendientes totales", l.PendingTotal, 1, 10000},
		{"el tamaño máximo (bytes)", l.MaxBytes, 1024, 5 << 18},
		{"las peticiones por minuto", l.RatePerMinute, 1, 10000},
		{"el historial (días)", l.HistoryDays, 1, 90},
	} {
		if c.value < c.min || c.value > c.max {
			return apperr.Newf(apperr.Invalid, "Revisa %s: debe estar entre %d y %d", c.name, c.min, c.max)
		}
	}
	if _, err := s.configured(ctx); err != nil {
		return err
	}
	raw, err := json.Marshal(l)
	if err != nil {
		return err
	}
	_, err = s.opts.Store.Relays().Patch(ctx, data.RelayID, data.Fields{"limits": json.RawMessage(raw)})
	return err
}

// Disconnect stops this node from receiving and withdraws its key.
func (s *Service) Disconnect(ctx context.Context) error {
	r, err := s.configured(ctx)
	if err != nil {
		return err
	}
	if r.OwnerNode == s.opts.Node {
		return apperr.New(apperr.Conflict, "Este nodo administra el relay: haz propietario a otro nodo o elimínalo antes de desconectarlo")
	}
	s.write.Lock()
	defer s.write.Unlock()
	if err := s.local.setState(ctx, stateDisconnected, "1"); err != nil {
		return err
	}
	row, err := s.nodeRow(ctx, s.opts.Node)
	if err != nil {
		return err
	}
	// A revoked entry stays, so reconnecting cannot undo the revocation.
	if row != nil && row.ArchivedAt == nil && row.RevokedAt == nil {
		if err := s.opts.Store.RelayNodes().Archive(ctx, s.opts.Node); err != nil {
			return err
		}
	}
	s.Changed("relay_node")
	s.notify()
	return nil
}

// Connect links this node again.
func (s *Service) Connect(ctx context.Context) error {
	if err := s.local.setState(ctx, stateDisconnected, ""); err != nil {
		return err
	}
	if err := s.ensureNode(ctx); err != nil {
		return err
	}
	s.Changed("relay_node")
	s.notify()
	return nil
}

// Revoke removes a node from the relay until it is linked again.
func (s *Service) Revoke(ctx context.Context, node string) error {
	r, err := s.configured(ctx)
	if err != nil {
		return err
	}
	if r.OwnerNode == node {
		return apperr.New(apperr.Conflict, "No se puede revocar el nodo que administra el relay: haz propietario a otro nodo antes")
	}
	return s.setRevoked(ctx, node, now())
}

// Link allows a revoked node again.
func (s *Service) Link(ctx context.Context, node string) error {
	if _, err := s.configured(ctx); err != nil {
		return err
	}
	return s.setRevoked(ctx, node, nil)
}

func (s *Service) setRevoked(ctx context.Context, node string, value any) error {
	s.write.Lock()
	defer s.write.Unlock()
	row, err := s.nodeRow(ctx, node)
	if err != nil {
		return err
	}
	if row == nil || row.ArchivedAt != nil {
		return apperr.New(apperr.NotFound, "Ese nodo no está vinculado al relay")
	}
	if _, err := s.opts.Store.RelayNodes().Patch(ctx, node, data.Fields{"revoked_at": value}); err != nil {
		return err
	}
	s.Changed("relay_node")
	s.notify()
	return nil
}

// View describes the relay for Settings, without any secret.
func (s *Service) View(ctx context.Context) (View, error) {
	v := View{Available: s.clientID != "", Simulated: s.mode == modeSimulated, Status: "none",
		Limits: DefaultLimits(), Nodes: []NodeView{}, Webhooks: []WebhookView{}}
	r, err := s.relay(ctx)
	if err != nil {
		return v, err
	}
	s.mu.Lock()
	if s.setup != nil {
		setup := *s.setup
		v.Setup = &setup
	}
	connected, contact, lastError, syncError := s.connected, s.lastContact, s.lastError, s.syncError
	status, ownerUpdate := s.status, s.ownerUpdate
	synced := make(map[string]string, len(s.synced))
	for id, at := range s.synced {
		synced[id] = at
	}
	s.mu.Unlock()
	if r == nil {
		return v, nil
	}
	v.Configured, v.URL, v.AccountName, v.OwnerNode = true, r.URL, r.AccountName, r.OwnerNode
	v.IsOwner, v.Version = r.OwnerNode == s.opts.Node, r.WorkerVersion
	// An update deploys the version of the owner, which may differ from ours.
	if v.IsOwner {
		v.UpdateAvailable = r.WorkerVersion != worker.Version
	} else {
		v.UpdateAvailable = ownerUpdate == releaseKey(*r)
	}
	v.Limits, v.Error = limitsOf(*r), syncError
	if v.Error == "" {
		v.Error = lastError
	}
	if !contact.IsZero() {
		v.LastContactAt = &contact
	}
	row, err := s.nodeRow(ctx, s.opts.Node)
	if err != nil {
		return v, err
	}
	switch {
	case s.mode == modeDisabled:
		v.Status = "none"
	case s.disconnected(ctx):
		v.Status = "disconnected"
	case row != nil && row.RevokedAt != nil && row.ArchivedAt == nil:
		v.Status = "revoked"
	case connected || !contact.IsZero() && time.Since(contact) < 2*time.Minute && lastError == "":
		v.Status = "connected"
	case lastError == "" || contact.IsZero():
		v.Status = "connecting"
	default:
		v.Status = "offline"
	}
	online := map[string]bool{}
	counts := map[string]webhookStatus{}
	if status != nil {
		v.Pending = status.Pending
		for _, n := range status.Nodes {
			online[n.ID] = n.Connected
		}
		for _, w := range status.Webhooks {
			counts[w.ID] = w
		}
	}
	names := map[string]string{s.opts.Node: s.opts.NodeName}
	if s.opts.Peers != nil {
		for _, p := range s.opts.Peers(ctx) {
			names[p.ID] = p.Name
		}
	}
	nodes, err := s.opts.Store.RelayNodes().ListAll(ctx, data.Filter{})
	if err != nil {
		return v, err
	}
	for _, n := range nodes {
		nv := NodeView{ID: n.NodeID, Name: names[n.NodeID], Owner: n.NodeID == r.OwnerNode,
			Local: n.NodeID == s.opts.Node, Connected: online[n.NodeID] && n.RevokedAt == nil}
		if n.RevokedAt != nil {
			if t, err := time.Parse(time.RFC3339Nano, *n.RevokedAt); err == nil {
				nv.RevokedAt = &t
			}
		}
		v.Nodes = append(v.Nodes, nv)
	}
	hooks, err := s.opts.Store.RelayWebhooks().ListAll(ctx, data.Filter{})
	if err != nil {
		return v, err
	}
	for _, h := range hooks {
		view := webhookView(*r, h)
		c, known := counts[h.ID]
		if v.IsOwner {
			view.Synced = synced[h.ID] == h.UpdatedAt
		} else {
			view.Synced = known
		}
		view.Pending, view.Received, view.Rejected = c.Pending, c.Received, c.Rejected
		view.Expired, view.Overflowed, view.LastEventAt = c.Expired, c.Overflowed, c.LastEventAt
		v.Webhooks = append(v.Webhooks, view)
	}
	return v, nil
}

func webhookView(r data.Relay, h data.RelayWebhook) WebhookView {
	created, _ := time.Parse(time.RFC3339Nano, h.CreatedAt)
	return WebhookView{ID: h.ID, Name: h.Name, Kind: h.Kind, Auth: h.Auth, Repo: h.Repo,
		URL: r.URL + "/h/" + h.ID, Enabled: h.Enabled != 0, CreatedAt: created}
}

// AutoHook reports whether new GitHub repositories should get a webhook
// automatically when the relay is configured.
func (s *Service) AutoHook(ctx context.Context) bool {
	l, err := s.Limits(ctx)
	return err == nil && l.AutoHook
}
