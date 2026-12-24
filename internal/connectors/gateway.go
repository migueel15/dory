package connectors

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
	"golang.org/x/oauth2"

	"github.com/migueel15/dory/internal/apperr"
)

const (
	// toolsListTimeout bounds a tools/list request against an upstream.
	toolsListTimeout = 30 * time.Second
	// toolsCallTimeout bounds a tools/call request against an upstream.
	toolsCallTimeout = 5 * time.Minute
	// resourceReadTimeout bounds a resources/read request against an upstream.
	resourceReadTimeout = 30 * time.Second
	// maxUIResourceBytes limits the HTML size of an MCP App ui:// resource.
	maxUIResourceBytes = 2 * 1024 * 1024
	// toolsCacheTTL is how long a connector's tool list is reused.
	toolsCacheTTL = 5 * time.Minute
)

// PeerForwarder sends gateway work to the node that owns a connector's
// credentials. It keeps this package independent from the mesh.
type PeerForwarder interface {
	Tools(ctx context.Context, node, connectorID string) ([]Tool, error)
	Call(ctx context.Context, node, connectorID, tool string, args json.RawMessage) (*sdk.CallToolResult, error)
}

// ResourceForwarder is optionally implemented by a PeerForwarder that relays
// MCP App ui:// resource reads to the owner node.
type ResourceForwarder interface {
	ReadResource(ctx context.Context, node, connectorID, uri string) (*UIResource, error)
}

// TokenRefresher is optionally implemented by an Authorizer that can force a
// refresh instead of waiting for the token to be close to expiry.
type TokenRefresher interface {
	RefreshToken(ctx context.Context, connectorID string) (*oauth2.Token, error)
}

// GatewayOption configures the gateway.
type GatewayOption func(*gateway)

// WithPeerForwarder sets where remote connectors are relayed.
func WithPeerForwarder(f PeerForwarder) GatewayOption {
	return func(g *gateway) { g.forwarder = f }
}

// WithVault lets the gateway prefer local credentials over forwarding to a
// remote owner node. When local credentials exist, the gateway never falls
// back to the remote node on error.
func WithVault(v Vault) GatewayOption {
	return func(g *gateway) { g.vault = v }
}

// WithGatewayClient replaces the base transport used to reach the upstreams.
func WithGatewayClient(c *http.Client) GatewayOption {
	return func(g *gateway) {
		if c != nil {
			g.base = c
		}
	}
}

// WithClock replaces the clock, for tests.
func WithClock(now func() time.Time) GatewayOption {
	return func(g *gateway) {
		if now != nil {
			g.now = now
		}
	}
}

// gateway is the default Gateway. It keeps one MCP session per connector and
// caches the namespaced tool list of each one.
type gateway struct {
	catalog    Catalog
	authorizer Authorizer
	vault      Vault
	nodeID     string
	forwarder  PeerForwarder
	base       *http.Client
	now        func() time.Time
	client     *sdk.Client

	mu    sync.Mutex
	state map[string]*connectorState
	rev   uint64
}

type connectorState struct {
	mu       sync.Mutex
	session  *sdk.ClientSession
	updated  time.Time
	tools    []Tool
	count    int
	cachedAt time.Time
	status   string
	lastErr  string
	peerIcon string
}

var _ Gateway = (*gateway)(nil)

// NewGateway returns the gateway over the catalog and the local vault-backed
// authorizer. An empty nodeID means this node owns every connector.
func NewGateway(catalog Catalog, authorizer Authorizer, nodeID string, opts ...GatewayOption) Gateway {
	caps := &sdk.ClientCapabilities{}
	caps.AddExtension("io.modelcontextprotocol/ui", map[string]any{
		"mimeTypes": []string{"text/html;profile=mcp-app"},
	})
	g := &gateway{
		catalog:    catalog,
		authorizer: authorizer,
		nodeID:     nodeID,
		base:       &http.Client{},
		now:        time.Now,
		client: sdk.NewClient(&sdk.Implementation{Name: "dory", Version: "2.0.0"}, &sdk.ClientOptions{
			Capabilities: caps,
		}),
		state: make(map[string]*connectorState),
	}
	for _, opt := range opts {
		opt(g)
	}
	return g
}

func (g *gateway) stateFor(connectorID string) *connectorState {
	g.mu.Lock()
	defer g.mu.Unlock()
	st, ok := g.state[connectorID]
	if !ok {
		st = &connectorState{}
		g.state[connectorID] = st
	}
	return st
}

// Tools lists the tools of every enabled connector that matches the scope.
// A connector that fails or needs authorization only affects its own tools.
func (g *gateway) Tools(ctx context.Context, scope Scope) ([]Tool, error) {
	conns, err := g.catalog.List(ctx)
	if err != nil {
		return nil, err
	}
	var out []Tool
	for _, conn := range conns {
		if conn.ArchivedAt != nil {
			continue
		}
		if !conn.Enabled {
			g.setStatus(conn.ID, StatusDisabled, "")
			continue
		}
		if !conn.Scope.Matches(scope) {
			continue
		}
		if g.isRemote(ctx, conn) {
			if g.forwarder == nil {
				g.setStatus(conn.ID, StatusError, "no mesh forwarder for the owner node")
				continue
			}
			tools, err := g.forwarder.Tools(ctx, conn.OwnerNode, conn.ID)
			if err != nil {
				g.recordError(conn.ID, err)
				continue
			}
			g.recordTools(conn.ID, len(tools))
			out = append(out, tools...)
			continue
		}
		tools, err := g.toolsFor(ctx, conn)
		if err != nil {
			g.recordError(conn.ID, err)
			continue
		}
		out = append(out, tools...)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

type peerRequestKey struct{}

// FromPeer limits a forwarded operation to one hop even during replication.
func FromPeer(ctx context.Context) context.Context {
	return context.WithValue(ctx, peerRequestKey{}, true)
}

// Call runs a tool on its upstream, locally or through the owner node.
func (g *gateway) Call(ctx context.Context, connectorID, tool string, args json.RawMessage) (*sdk.CallToolResult, error) {
	conn, err := g.catalog.Get(ctx, connectorID)
	if err != nil {
		return nil, err
	}
	if conn.ArchivedAt != nil || !conn.Enabled {
		return nil, ErrNotFound
	}
	name := upstreamToolName(tool)
	if g.isRemote(ctx, conn) {
		if ctx.Value(peerRequestKey{}) == true {
			return nil, apperr.New(apperr.Unreachable, "connector owner changed")
		}
		if g.forwarder == nil {
			return nil, apperr.New(apperr.Unreachable, "no mesh forwarder for the owner node")
		}
		res, err := g.forwarder.Call(ctx, conn.OwnerNode, conn.ID, name, args)
		if err != nil {
			g.recordError(conn.ID, err)
			return nil, err
		}
		g.setStatus(conn.ID, StatusConnected, "")
		return res, nil
	}
	session, err := g.sessionFor(ctx, conn)
	if err != nil {
		g.recordError(conn.ID, err)
		return nil, err
	}
	arguments := any(map[string]any{})
	if len(args) > 0 {
		if err := json.Unmarshal(args, &arguments); err != nil {
			return nil, ErrInvalid.Msgf("tool arguments: %v", err)
		}
	}
	callCtx, cancel := context.WithTimeout(ctx, toolsCallTimeout)
	defer cancel()
	res, err := session.CallTool(callCtx, &sdk.CallToolParams{Name: name, Arguments: arguments})
	if err != nil {
		g.dropSession(conn.ID, session)
		g.recordError(conn.ID, err)
		return nil, fmt.Errorf("connector %s: call %s: %w", conn.Slug, name, err)
	}
	g.setStatus(conn.ID, StatusConnected, "")
	return res, nil
}

// ReadResource reads an MCP App ui:// resource from its upstream connector,
// locally or through the owner node.
func (g *gateway) ReadResource(ctx context.Context, connectorID, uri string) (*UIResource, error) {
	if !strings.HasPrefix(uri, "ui://") {
		return nil, ErrInvalid.Msgf("ui resource uri must start with ui://")
	}
	conn, err := g.catalog.Get(ctx, connectorID)
	if err != nil {
		return nil, err
	}
	if conn.ArchivedAt != nil || !conn.Enabled {
		return nil, ErrNotFound
	}
	if g.isRemote(ctx, conn) {
		if ctx.Value(peerRequestKey{}) == true {
			return nil, apperr.New(apperr.Unreachable, "connector owner changed")
		}
		rf, ok := g.forwarder.(ResourceForwarder)
		if !ok {
			return nil, apperr.New(apperr.Unreachable, "no mesh forwarder for ui resources")
		}
		res, err := rf.ReadResource(ctx, conn.OwnerNode, conn.ID, uri)
		if err != nil {
			g.recordError(conn.ID, err)
			return nil, err
		}
		g.setStatus(conn.ID, StatusConnected, "")
		return res, nil
	}
	session, err := g.sessionFor(ctx, conn)
	if err != nil {
		g.recordError(conn.ID, err)
		return nil, err
	}
	readCtx, cancel := context.WithTimeout(ctx, resourceReadTimeout)
	defer cancel()
	res, err := session.ReadResource(readCtx, &sdk.ReadResourceParams{URI: uri})
	if err != nil {
		g.dropSession(conn.ID, session)
		g.recordError(conn.ID, err)
		return nil, fmt.Errorf("connector %s: read resource %s: %w", conn.Slug, uri, err)
	}
	g.setStatus(conn.ID, StatusConnected, "")
	return extractUIResource(uri, res)
}

func extractUIResource(uri string, res *sdk.ReadResourceResult) (*UIResource, error) {
	if res == nil || len(res.Contents) == 0 {
		return nil, ErrNotFound.Msgf("empty ui resource %s", uri)
	}
	for _, c := range res.Contents {
		if c == nil {
			continue
		}
		mime := strings.TrimSpace(c.MIMEType)
		if mime != "" && !strings.HasPrefix(strings.ToLower(mime), "text/html") {
			continue
		}
		var html string
		switch {
		case c.Text != "":
			html = c.Text
		case len(c.Blob) > 0:
			html = string(c.Blob)
		default:
			continue
		}
		if len(html) > maxUIResourceBytes {
			return nil, ErrInvalid.Msgf("ui resource exceeds %d bytes", maxUIResourceBytes)
		}
		if mime == "" {
			mime = "text/html;profile=mcp-app"
		}
		return &UIResource{URI: uri, MIMEType: mime, HTML: html}, nil
	}
	return nil, ErrInvalid.Msgf("ui resource %s has no text/html content", uri)
}

// Test forgets the cached tools of one connector, connects to it and lists its
// tools, updating the status. It works even when the connector is disabled.
func (g *gateway) Test(ctx context.Context, connectorID string) ([]Tool, error) {
	g.Invalidate(connectorID)
	conn, err := g.catalog.Get(ctx, connectorID)
	if err != nil {
		return nil, err
	}
	if conn.ArchivedAt != nil {
		return nil, ErrNotFound
	}
	if g.isRemote(ctx, conn) {
		if ctx.Value(peerRequestKey{}) == true {
			return nil, apperr.New(apperr.Unreachable, "connector owner changed")
		}
		if g.forwarder == nil {
			err := apperr.New(apperr.Unreachable, "no mesh forwarder for the owner node")
			g.recordError(conn.ID, err)
			return nil, err
		}
		tools, err := g.forwarder.Tools(ctx, conn.OwnerNode, conn.ID)
		if err != nil {
			g.recordError(conn.ID, err)
			return nil, err
		}
		g.recordTools(conn.ID, len(tools))
		return tools, nil
	}
	tools, err := g.toolsFor(ctx, conn)
	if err != nil {
		g.recordError(conn.ID, err)
		return nil, err
	}
	return tools, nil
}

// Status reports the state of every connector of this node.
func (g *gateway) Status(ctx context.Context) []ConnectorStatus {
	conns, err := g.catalog.List(ctx)
	if err != nil {
		return nil
	}
	out := make([]ConnectorStatus, 0, len(conns))
	for _, conn := range conns {
		if conn.ArchivedAt != nil {
			continue
		}
		if !conn.Enabled {
			g.setStatus(conn.ID, StatusDisabled, "")
			out = append(out, g.statusOf(conn))
			continue
		}
		if !g.isRemote(ctx, conn) {
			if _, err := g.toolsFor(ctx, conn); err != nil {
				g.recordError(conn.ID, err)
			}
		} else if g.forwarder == nil {
			g.setStatus(conn.ID, StatusError, "no mesh forwarder for the owner node")
		} else if tools, err := g.remoteStatus(ctx, conn); err != nil {
			g.recordError(conn.ID, err)
		} else {
			g.recordTools(conn.ID, len(tools))
		}
		out = append(out, g.statusOf(conn))
	}
	return out
}

// Invalidate forgets the cached tool list of a connector.
func (g *gateway) Invalidate(connectorID string) {
	g.mu.Lock()
	g.rev++
	g.mu.Unlock()
	st := g.stateFor(connectorID)
	st.mu.Lock()
	st.tools = nil
	st.count = 0
	st.cachedAt = time.Time{}
	st.mu.Unlock()
}

// InvalidateAll forgets every cached tool list.
func (g *gateway) InvalidateAll() {
	g.mu.Lock()
	g.rev++
	states := make([]*connectorState, 0, len(g.state))
	for _, st := range g.state {
		states = append(states, st)
	}
	g.mu.Unlock()
	for _, st := range states {
		st.mu.Lock()
		st.tools = nil
		st.count = 0
		st.cachedAt = time.Time{}
		st.mu.Unlock()
	}
}

// CatalogVersion changes when a connector changes or the cache is invalidated,
// so the MCP server knows it has to rebuild its tool list.
func (g *gateway) CatalogVersion() uint64 {
	g.mu.Lock()
	rev := g.rev
	g.mu.Unlock()
	conns, err := g.catalog.List(context.Background())
	if err != nil {
		return rev
	}
	h := fnv.New64a()
	for _, conn := range conns {
		fmt.Fprintf(h, "%s|%s|%s|%s|%t|%s|%s|%d|%v\n",
			conn.ID, conn.Slug, conn.URL, conn.Scope, conn.Enabled, conn.Auth, conn.OwnerNode,
			conn.UpdatedAt.UnixNano(), conn.ArchivedAt)
	}
	return h.Sum64() ^ rev
}

// toolsFor returns the cached tools of a local connector, connecting and
// listing when needed.
func (g *gateway) toolsFor(ctx context.Context, conn Connector) ([]Tool, error) {
	st := g.stateFor(conn.ID)
	st.mu.Lock()
	defer st.mu.Unlock()
	if !st.updated.IsZero() && !st.updated.Equal(conn.UpdatedAt) {
		g.closeLocked(st)
	}
	ttl := toolsCacheTTL
	if IsLoopback(conn.URL) {
		ttl = 15 * time.Second
	}
	if st.tools != nil && g.now().Sub(st.cachedAt) < ttl {
		return st.tools, nil
	}
	if st.session == nil {
		session, err := g.connect(ctx, conn)
		if err != nil {
			return nil, err
		}
		st.session = session
		st.updated = conn.UpdatedAt
	}
	tools, err := g.list(ctx, st.session, conn)
	if err != nil {
		// A stale session fails every request: reconnect once and retry.
		g.closeLocked(st)
		session, cerr := g.connect(ctx, conn)
		if cerr != nil {
			return nil, cerr
		}
		st.session = session
		st.updated = conn.UpdatedAt
		tools, err = g.list(ctx, st.session, conn)
		if err != nil {
			return nil, err
		}
	}
	st.tools = tools
	st.count = len(tools)
	st.cachedAt = g.now()
	st.status = StatusConnected
	st.lastErr = ""
	return tools, nil
}

func (g *gateway) list(ctx context.Context, session *sdk.ClientSession, conn Connector) ([]Tool, error) {
	listCtx, cancel := context.WithTimeout(ctx, toolsListTimeout)
	defer cancel()
	res, err := session.ListTools(listCtx, nil)
	if err != nil {
		return nil, fmt.Errorf("connector %s: list tools: %w", conn.Slug, err)
	}
	out := make([]Tool, 0, len(res.Tools))
	for _, tool := range res.Tools {
		uiURI, uiTitle, uiVis := extractUIMeta(tool.Meta)
		out = append(out, Tool{
			Connector:     conn.ID,
			Name:          conn.Slug + "__" + tool.Name,
			Title:         strings.TrimSpace(tool.Title),
			Description:   tool.Description,
			InputSchema:   marshalSchema(tool.InputSchema),
			UIResourceURI: uiURI,
			UITitle:       uiTitle,
			UIVisibility:  uiVis,
			Annotations:   extractToolAnnotations(tool.Annotations),
		})
	}
	return out, nil
}

func extractUIMeta(meta sdk.Meta) (string, string, []string) {
	if len(meta) == 0 {
		return "", "", nil
	}
	var uri, title string
	var vis []string
	if rawUI, ok := meta["ui"].(map[string]any); ok {
		if u, ok := rawUI["resourceUri"].(string); ok && strings.HasPrefix(u, "ui://") {
			uri = u
		}
		if t, ok := rawUI["title"].(string); ok {
			title = strings.TrimSpace(t)
		}
		if rawVis, ok := rawUI["visibility"].([]any); ok {
			for _, v := range rawVis {
				if s, ok := v.(string); ok && s != "" {
					vis = append(vis, s)
				}
			}
		}
	}
	if uri == "" {
		if u, ok := meta["ui/resourceUri"].(string); ok && strings.HasPrefix(u, "ui://") {
			uri = u
		}
	}
	if title == "" {
		if t, ok := meta["ui/title"].(string); ok {
			title = strings.TrimSpace(t)
		}
	}
	return uri, title, vis
}

func extractToolAnnotations(ann *sdk.ToolAnnotations) *ToolAnnotations {
	if ann == nil {
		return nil
	}
	out := &ToolAnnotations{
		Title:           ann.Title,
		DestructiveHint: ann.DestructiveHint,
	}
	if ann.ReadOnlyHint {
		v := true
		out.ReadOnlyHint = &v
	}
	if ann.IdempotentHint {
		v := true
		out.IdempotentHint = &v
	}
	return out
}

// sessionFor returns a session for the connector, replacing it when the
// connector definition changed.
func (g *gateway) sessionFor(ctx context.Context, conn Connector) (*sdk.ClientSession, error) {
	st := g.stateFor(conn.ID)
	st.mu.Lock()
	defer st.mu.Unlock()
	if st.session != nil && !st.updated.Equal(conn.UpdatedAt) {
		g.closeLocked(st)
	}
	if st.session != nil {
		return st.session, nil
	}
	session, err := g.connect(ctx, conn)
	if err != nil {
		return nil, err
	}
	st.session = session
	st.updated = conn.UpdatedAt
	return session, nil
}

func (g *gateway) connect(ctx context.Context, conn Connector) (*sdk.ClientSession, error) {
	if conn.URL == StdioURL {
		return g.connectStdio(ctx, conn)
	}
	transport := &sdk.StreamableClientTransport{
		Endpoint:             conn.URL,
		HTTPClient:           g.httpClient(conn),
		MaxRetries:           -1,
		DisableStandaloneSSE: true,
	}
	session, err := g.client.Connect(ctx, transport, nil)
	if err != nil {
		return nil, fmt.Errorf("connector %s: connect: %w", conn.Slug, err)
	}
	return session, nil
}

func (g *gateway) dropSession(connectorID string, session *sdk.ClientSession) {
	st := g.stateFor(connectorID)
	st.mu.Lock()
	defer st.mu.Unlock()
	if st.session == session {
		g.closeLocked(st)
	}
}

func (g *gateway) closeLocked(st *connectorState) {
	if st.session != nil {
		_ = st.session.Close()
	}
	st.session = nil
	st.peerIcon = ""
	st.updated = time.Time{}
	st.tools = nil
	st.count = 0
	st.cachedAt = time.Time{}
}

// httpClient returns a client whose requests carry a fresh bearer token and
// that refreshes it once when the upstream answers 401.
func (g *gateway) httpClient(conn Connector) *http.Client {
	base := g.base.Transport
	if base == nil {
		base = http.DefaultTransport
	}
	return &http.Client{Transport: &authTransport{
		base:        base,
		connectorID: conn.ID,
		authorizer:  g.authorizer,
	}}
}

// authTransport injects the bearer token of a connector and retries a request
// once after a 401, forcing a token refresh.
type authTransport struct {
	base        http.RoundTripper
	connectorID string
	authorizer  Authorizer
}

func (t *authTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	token, err := t.token(req.Context())
	if err != nil {
		return nil, err
	}
	resp, err := t.send(req, token)
	if err != nil || resp.StatusCode != http.StatusUnauthorized {
		return resp, err
	}
	if a, ok := t.authorizer.(*OAuthAuthorizer); ok {
		a.recordChallenge(t.connectorID, req.URL.String(), resp.Header.Values("WWW-Authenticate"))
	}
	fresh, err := t.refresh(req.Context())
	if err != nil || fresh == nil || fresh.AccessToken == tokenValue(token) {
		return resp, nil
	}
	if req.GetBody == nil && req.Body != nil {
		// The body cannot be replayed; keep the original answer.
		return resp, nil
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	resp.Body.Close()
	retry := req.Clone(req.Context())
	if req.GetBody != nil {
		body, err := req.GetBody()
		if err != nil {
			return nil, err
		}
		retry.Body = body
	}
	return t.send(retry, fresh)
}

func (t *authTransport) send(req *http.Request, token *oauth2.Token) (*http.Response, error) {
	clone := req.Clone(req.Context())
	if tokenValue(token) != "" {
		clone.Header.Set("Authorization", "Bearer "+tokenValue(token))
	}
	clone.Header.Set("Accept", "application/json, text/event-stream")
	return t.base.RoundTrip(clone)
}

func (t *authTransport) token(ctx context.Context) (*oauth2.Token, error) {
	if t.authorizer == nil {
		return nil, nil
	}
	return t.authorizer.Token(ctx, t.connectorID)
}

func (t *authTransport) refresh(ctx context.Context) (*oauth2.Token, error) {
	if t.authorizer == nil {
		return nil, nil
	}
	if refresher, ok := t.authorizer.(TokenRefresher); ok {
		return refresher.RefreshToken(ctx, t.connectorID)
	}
	return t.authorizer.Token(ctx, t.connectorID)
}

func (g *gateway) isRemote(ctx context.Context, conn Connector) bool {
	if g.nodeID == "" || conn.OwnerNode == "" || conn.OwnerNode == g.nodeID {
		return false
	}
	// A local credential cannot move a loopback listener to this machine.
	if IsLoopback(conn.URL) {
		return true
	}
	if g.hasLocalCredentials(ctx, conn) {
		return false
	}
	return true
}

func (g *gateway) hasLocalCredentials(ctx context.Context, conn Connector) bool {
	if conn.Auth == AuthNone {
		return true
	}
	if g.vault == nil {
		return false
	}
	cred, ok, err := g.vault.Get(ctx, conn.ID)
	if err != nil || !ok {
		return false
	}
	switch conn.Auth {
	case AuthBearer:
		return cred.BearerToken != ""
	case AuthOAuth, AuthBYOOAuth:
		return cred.AccessToken != "" || cred.RefreshToken != ""
	default:
		return false
	}
}

// statusOf builds the status of a connector from the tracked state. A
// connector that was never touched reports an error so the UI can offer Test.
func (g *gateway) statusOf(conn Connector) ConnectorStatus {
	st := g.stateFor(conn.ID)
	st.mu.Lock()
	defer st.mu.Unlock()
	status := st.status
	if status == "" {
		status = StatusError
	}
	return ConnectorStatus{
		ConnectorID: conn.ID,
		Slug:        conn.Slug,
		Status:      status,
		Tools:       st.count,
		OwnerNode:   conn.OwnerNode,
		LastError:   st.lastErr,
	}
}

func (g *gateway) setStatus(connectorID, status, lastErr string) {
	st := g.stateFor(connectorID)
	st.mu.Lock()
	defer st.mu.Unlock()
	st.status = status
	st.lastErr = lastErr
}

func (g *gateway) recordTools(connectorID string, count int) {
	st := g.stateFor(connectorID)
	st.mu.Lock()
	defer st.mu.Unlock()
	st.status = StatusConnected
	st.lastErr = ""
	st.count = count
	if count == 0 {
		st.tools = nil
	}
}

func (g *gateway) recordError(connectorID string, err error) {
	status := StatusError
	if errors.Is(err, ErrNeedsAuth) || apperr.CodeOf(err) == apperr.ConnectorNeedsAuth || apperr.CodeOf(err) == apperr.Unauthorized || IsUnauthorized(err) {
		status = StatusNeedsAuth
	}
	g.setStatus(connectorID, status, err.Error())
}

// IsUnauthorized recognizes authentication failures reported by the MCP SDK.
func IsUnauthorized(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.HasSuffix(msg, ": unauthorized") || msg == "unauthorized" || strings.Contains(msg, "401 unauthorized")
}

func tokenValue(token *oauth2.Token) string {
	if token == nil {
		return ""
	}
	return token.AccessToken
}

// upstreamToolName accepts both the namespaced name and the raw upstream name.
func upstreamToolName(name string) string {
	if _, raw, ok := strings.Cut(name, "__"); ok {
		return raw
	}
	return name
}

// marshalSchema keeps the upstream schema as raw JSON, defaulting to an empty
// object schema when the upstream does not send one.
func marshalSchema(schema any) json.RawMessage {
	if schema == nil {
		return json.RawMessage(`{"type":"object"}`)
	}
	raw, err := json.Marshal(schema)
	if err != nil || len(raw) == 0 || string(raw) == "null" {
		return json.RawMessage(`{"type":"object"}`)
	}
	return raw
}

// MeshForwarder is the PeerForwarder over the mesh client. The peer exposes
// the tools and calls of a connector it owns under /peer/v2/connectors/{id}.
type MeshForwarder struct {
	Client interface {
		Call(ctx context.Context, node, method, path string, in, out any) error
	}
}

var _ PeerForwarder = MeshForwarder{}
var _ ResourceForwarder = MeshForwarder{}

// ReadResource asks the owner node to read a ui:// resource of one connector.
func (f MeshForwarder) ReadResource(ctx context.Context, node, connectorID, uri string) (*UIResource, error) {
	in := struct {
		URI string `json:"uri"`
	}{URI: uri}
	var out UIResource
	path := "/peer/v2/connectors/" + url.PathEscape(connectorID) + "/resource"
	if err := f.Client.Call(ctx, node, http.MethodPost, path, in, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// Tools asks the owner node for the tools of one connector.
func (f MeshForwarder) Tools(ctx context.Context, node, connectorID string) ([]Tool, error) {
	tools, _, err := f.toolsWithIcon(ctx, node, connectorID)
	return tools, err
}

func (f MeshForwarder) toolsWithIcon(ctx context.Context, node, connectorID string) ([]Tool, string, error) {
	var out struct {
		Icon  string `json:"icon"`
		Tools []Tool `json:"tools"`
	}
	path := "/peer/v2/connectors/" + url.PathEscape(connectorID) + "/tools"
	if err := f.Client.Call(ctx, node, http.MethodGet, path, nil, &out); err != nil {
		return nil, "", err
	}
	return out.Tools, out.Icon, nil
}

// Call asks the owner node to run a tool of one connector.
func (f MeshForwarder) Call(ctx context.Context, node, connectorID, tool string, args json.RawMessage) (*sdk.CallToolResult, error) {
	in := struct {
		Tool      string          `json:"tool"`
		Arguments json.RawMessage `json:"arguments,omitempty"`
	}{Tool: tool, Arguments: args}
	var out sdk.CallToolResult
	path := "/peer/v2/connectors/" + url.PathEscape(connectorID) + "/call"
	if err := f.Client.Call(ctx, node, http.MethodPost, path, in, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// IsLoopback identifies HTTP endpoints bound to a specific machine.
func IsLoopback(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	addr, _ := netip.ParseAddr(host)
	return host == "localhost" || strings.HasSuffix(host, ".localhost") || addr.Unmap().IsLoopback()
}

// ServerIcon reads initialization metadata without opening a new session.
func (g *gateway) ServerIcon(id string) string {
	st := g.stateFor(id)
	st.mu.Lock()
	defer st.mu.Unlock()
	if st.peerIcon != "" || st.session == nil {
		return st.peerIcon
	}
	init := st.session.InitializeResult()
	if init != nil && init.ServerInfo != nil {
		for _, icon := range init.ServerInfo.Icons {
			if src := IconSource(icon.Source); src != "" {
				return src
			}
		}
	}
	return ""
}

func (g *gateway) remoteStatus(ctx context.Context, c Connector) ([]Tool, error) {
	f, ok := g.forwarder.(MeshForwarder)
	if !ok {
		return g.forwarder.Tools(ctx, c.OwnerNode, c.ID)
	}
	tools, icon, err := f.toolsWithIcon(ctx, c.OwnerNode, c.ID)
	st := g.stateFor(c.ID)
	st.mu.Lock()
	st.peerIcon = IconSource(icon)
	st.mu.Unlock()
	return tools, err
}
