package connectors

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/modelcontextprotocol/go-sdk/oauthex"
	"golang.org/x/oauth2"

	"github.com/migueel15/dory/internal/apperr"
)

// ErrNeedsAuth reports that a connector has no usable token and the user must
// run the authorization flow again. The gateway maps it to StatusNeedsAuth.
var ErrNeedsAuth = apperr.New(apperr.ConnectorNeedsAuth, "connector needs authorization")

const (
	// stateTTL bounds how long an authorization may sit between Begin and
	// Complete.
	stateTTL = 10 * time.Minute
	// stateBytes is the entropy of the anti-CSRF state value.
	stateBytes = 32
	// refreshLeeway is how long before expiry Dory refreshes a token.
	refreshLeeway = 60 * time.Second
	// defaultRedirectURI is used when no builder or explicit URI is supplied.
	defaultRedirectURI = "http://127.0.0.1:7700/api/connectors/oauth/callback"
	// revocationTimeout bounds the best-effort revocation request.
	revocationTimeout = 10 * time.Second
)

// Option configures an OAuthAuthorizer.
type Option func(*OAuthAuthorizer)

// WithNodeID sets the node that becomes the owner of a connector once its
// authorization completes.
func WithNodeID(nodeID string) Option {
	return func(a *OAuthAuthorizer) { a.nodeID = nodeID }
}

// WithHTTPClient replaces the HTTP client used for discovery, registration,
// token exchange and revocation.
func WithHTTPClient(c *http.Client) Option {
	return func(a *OAuthAuthorizer) {
		if c != nil {
			a.client = c
		}
	}
}

// WithRedirectURI fixes the loopback callback URI registered with the server.
func WithRedirectURI(uri string) Option {
	return func(a *OAuthAuthorizer) {
		if uri != "" {
			a.redirectURI = uri
		}
	}
}

// WithRedirectURIBuilder computes the loopback callback URI on every Begin, so
// it can follow the port the API is actually listening on.
func WithRedirectURIBuilder(build func() string) Option {
	return func(a *OAuthAuthorizer) {
		if build != nil {
			a.redirectBuilder = build
		}
	}
}

// OAuthAuthorizer implements Authorizer with OAuth 2.1 discovery, dynamic
// client registration, PKCE and refresh, plus the BYO variant where the user
// supplies their own application credentials.
type OAuthAuthorizer struct {
	challenges sync.Map // connector id -> resourceChallenge, captured on HTTP 401
	catalog    Catalog
	vault      Vault
	nodeID     string
	client     *http.Client

	redirectURI     string
	redirectBuilder func() string

	now func() time.Time

	mu      sync.Mutex
	pending map[string]pendingAuth

	locksMu sync.Mutex
	locks   map[string]*sync.Mutex
}

var _ Authorizer = (*OAuthAuthorizer)(nil)

// pendingAuth is a single authorization in progress. It is consumed by the
// first Complete call, whether it succeeds or not.
type pendingAuth struct {
	enableAfterAuth bool
	connectorID     string
	verifier        string
	returnURL       string
	redirectURI     string
	tokenURL        string
	clientID        string
	resource        string
	expiresAt       time.Time
}

// oauthEndpoints are the authorization server URLs resolved for a connector.
type oauthEndpoints struct {
	cimd             bool
	authURL          string
	tokenURL         string
	registrationURL  string
	revocationURL    string
	resource         string
	scopes           []string
	tokenAuthMethods []string
}

// NewOAuthAuthorizer returns an authorizer over the given catalog and vault.
func NewOAuthAuthorizer(catalog Catalog, vault Vault, opts ...Option) *OAuthAuthorizer {
	a := &OAuthAuthorizer{
		catalog:     catalog,
		vault:       vault,
		client:      &http.Client{Timeout: 30 * time.Second},
		redirectURI: defaultRedirectURI,
		now:         time.Now,
		pending:     make(map[string]pendingAuth),
		locks:       make(map[string]*sync.Mutex),
	}
	for _, opt := range opts {
		opt(a)
	}
	return a
}

// Begin resolves the authorization server, registers a client when the server
// supports it and returns the authorization URL with a one-time state and a
// PKCE S256 challenge.
func (a *OAuthAuthorizer) Begin(ctx context.Context, connectorID, returnURL string) (string, error) {
	return a.begin(ctx, connectorID, returnURL, false, a.redirect())
}

// BeginAndEnable activates a newly imported connector only after consent.
func (a *OAuthAuthorizer) BeginAndEnable(ctx context.Context, id string, port uint16) (string, error) {
	redirect := a.redirect()
	if port != 0 {
		redirect = fmt.Sprintf("http://127.0.0.1:%d/api/connectors/oauth/callback", port)
	}
	return a.begin(ctx, id, "", true, redirect)
}

func (a *OAuthAuthorizer) begin(ctx context.Context, connectorID, returnURL string, enable bool, redirectURI string) (string, error) {
	if connectorID == "" {
		return "", ErrInvalid.Msgf("the connector id is required")
	}
	conn, err := a.catalog.Get(ctx, connectorID)
	if err != nil {
		return "", err
	}
	if IsLoopback(conn.URL) && conn.OwnerNode != "" && conn.OwnerNode != a.nodeID {
		return "", ErrInvalid.Msgf("authorize local connectors on the owner node")
	}
	if conn.Auth != AuthOAuth && conn.Auth != AuthBYOOAuth {
		return "", ErrInvalid.Msgf("connector %s does not use OAuth", connectorID)
	}
	cred, _, err := a.vault.Get(ctx, connectorID)
	if err != nil {
		return "", err
	}

	clientID := firstNonEmpty(cred.ClientID, conn.OAuth.ClientID)
	// Registrations may be restricted to the callback port of the node
	// that started the previous flow.
	if conn.Auth == AuthOAuth && len(cred.RegisteredClient) > 0 {
		var reg struct {
			Redirects []string `json:"redirect_uris"`
		}
		if json.Unmarshal(cred.RegisteredClient, &reg) == nil && len(reg.Redirects) > 0 && !slices.Contains(reg.Redirects, redirectURI) {
			clientID = ""
		}
	}
	needRegistration := conn.Auth == AuthOAuth && clientID == ""
	ep, err := a.resolve(ctx, conn, needRegistration)
	if err != nil {
		return "", err
	}

	clientSecret := cred.ClientSecret
	// Use only an explicitly deployed public identity. Never invent a metadata URL.
	if needRegistration && ep.cimd {
		if id := os.Getenv("DORY_MCP_CLIENT_METADATA_URL"); validMetadataID(id) {
			clientID = id
			clientSecret = ""
		}
	}
	if conn.Auth == AuthOAuth && clientID == "" {
		if ep.registrationURL == "" {
			return "", errors.New("El proveedor no ofrece registro automático. Configura un cliente OAuth admitido por el proveedor.")
		}
		scopes := connectorScopes(conn, ep)
		reg, err := oauthex.RegisterClient(ctx, ep.registrationURL, &oauthex.ClientRegistrationMetadata{
			RedirectURIs:            []string{redirectURI},
			TokenEndpointAuthMethod: tokenEndpointAuthMethod(ep.tokenAuthMethods),
			GrantTypes:              []string{"authorization_code", "refresh_token"},
			ResponseTypes:           []string{"code"},
			ClientName:              "Dory",
			Scope:                   strings.Join(scopes, " "),
		}, a.client)
		if err != nil {
			if strings.HasPrefix(err.Error(), "registration failed with status 403 ") {
				return "", errors.New("El servidor rechazó el registro de Dory (403). Comprueba si exige un cliente previamente aprobado.")
			}
			return "", errors.New("Falló el registro OAuth. Revisa los requisitos del proveedor y la URL de retorno.")
		}
		clientID = reg.ClientID
		clientSecret = reg.ClientSecret
		cred.ClientID = reg.ClientID
		cred.ClientSecret = reg.ClientSecret
		if raw, err := json.Marshal(reg); err == nil {
			cred.RegisteredClient = raw
		}
		if err := a.vault.Put(ctx, connectorID, cred); err != nil {
			return "", err
		}
	}
	if conn.Auth == AuthBYOOAuth && (clientID == "" || clientSecret == "") {
		return "", ErrCredentials.Msgf("connector %s needs its own client id and client secret in the vault", connectorID)
	}

	verifier := oauth2.GenerateVerifier()
	state, err := randomState()
	if err != nil {
		return "", err
	}

	cfg := &oauth2.Config{
		ClientID:     clientID,
		ClientSecret: clientSecret,
		Endpoint:     oauth2.Endpoint{AuthURL: ep.authURL, TokenURL: ep.tokenURL},
		RedirectURL:  redirectURI,
		Scopes:       connectorScopes(conn, ep),
	}
	opts := []oauth2.AuthCodeOption{oauth2.S256ChallengeOption(verifier)}
	if ep.resource != "" {
		opts = append(opts, oauth2.SetAuthURLParam("resource", ep.resource))
	}
	if conn.Auth == AuthBYOOAuth {
		// Google only returns a refresh token with offline access and an
		// explicit consent prompt.
		opts = append(opts, oauth2.AccessTypeOffline, oauth2.ApprovalForce)
	}
	authURL := cfg.AuthCodeURL(state, opts...)

	a.mu.Lock()
	a.dropExpiredLocked()
	a.pending[state] = pendingAuth{
		connectorID:     connectorID,
		enableAfterAuth: enable,
		verifier:        verifier,
		returnURL:       returnURL,
		redirectURI:     redirectURI,
		tokenURL:        ep.tokenURL,
		clientID:        clientID,
		resource:        ep.resource,
		expiresAt:       a.now().Add(stateTTL),
	}
	a.mu.Unlock()

	return authURL, nil
}

// Complete consumes the state, exchanges the code and stores the credentials.
func (a *OAuthAuthorizer) Complete(ctx context.Context, state, code string) (string, error) {
	if state == "" || code == "" {
		return "", ErrInvalid.Msgf("the state and code are required")
	}
	p, ok := a.consume(state)
	if !ok {
		return "", ErrInvalid.Msgf("unknown, expired or already used oauth state")
	}
	conn, err := a.catalog.Get(ctx, p.connectorID)
	if err != nil {
		return "", err
	}
	cred, _, err := a.vault.Get(ctx, p.connectorID)
	if err != nil {
		return "", err
	}
	clientID := p.clientID
	if clientID != cred.ClientID && validMetadataID(clientID) {
		cred.ClientID = clientID
		cred.ClientSecret = ""
		cred.RegisteredClient = nil
	} else if cred.ClientID != "" && cred.ClientID != clientID {
		return "", errors.New("La identidad OAuth cambió. Vuelve a conectar.")
	}
	cfg := &oauth2.Config{
		ClientID:     clientID,
		ClientSecret: cred.ClientSecret,
		Endpoint:     oauth2.Endpoint{TokenURL: p.tokenURL},
		RedirectURL:  p.redirectURI,
		Scopes:       conn.OAuth.Scopes,
	}
	opts := []oauth2.AuthCodeOption{oauth2.VerifierOption(p.verifier)}
	if p.resource != "" {
		opts = append(opts, oauth2.SetAuthURLParam("resource", p.resource))
	}
	token, err := cfg.Exchange(ctx, code, opts...)
	if err != nil {
		return "", errors.New("El servidor no aceptó el intercambio del código OAuth. Comprueba la URL de retorno y vuelve a conectar.")
	}

	cred.AccessToken = token.AccessToken
	cred.RefreshToken = token.RefreshToken
	cred.Expiry = token.Expiry
	cred.TokenType = token.Type()
	if err := a.vault.Put(ctx, p.connectorID, cred); err != nil {
		return "", err
	}

	if a.nodeID != "" && conn.OwnerNode == "" {
		conn.OwnerNode = a.nodeID
		if _, err := a.catalog.Save(ctx, conn); err != nil {
			return "", err
		}
	}
	if p.enableAfterAuth && !conn.Enabled {
		if err := a.catalog.SetEnabled(ctx, conn.ID, true); err != nil {
			return "", err
		}
	}
	return p.connectorID, nil
}

// Token returns a valid token, refreshing it shortly before it expires. One
// mutex per connector keeps concurrent refreshes from racing.
func (a *OAuthAuthorizer) Token(ctx context.Context, connectorID string) (*oauth2.Token, error) {
	return a.token(ctx, connectorID, false)
}

// RefreshToken forces a token refresh. The gateway uses it after an upstream
// answers 401 even when the local expiry still looks valid.
func (a *OAuthAuthorizer) RefreshToken(ctx context.Context, connectorID string) (*oauth2.Token, error) {
	return a.token(ctx, connectorID, true)
}

func (a *OAuthAuthorizer) token(ctx context.Context, connectorID string, force bool) (*oauth2.Token, error) {
	lock := a.lockFor(connectorID)
	lock.Lock()
	defer lock.Unlock()

	conn, err := a.catalog.Get(ctx, connectorID)
	if err != nil {
		return nil, err
	}
	switch conn.Auth {
	case AuthNone:
		return nil, nil
	case AuthBearer:
		cred, ok, err := a.vault.Get(ctx, connectorID)
		if err != nil {
			return nil, err
		}
		if !ok || cred.BearerToken == "" {
			return nil, ErrNeedsAuth.With("connector_id", connectorID)
		}
		return &oauth2.Token{AccessToken: cred.BearerToken, TokenType: "Bearer"}, nil
	case AuthOAuth, AuthBYOOAuth:
	default:
		return nil, ErrInvalid.Msgf("connector %s has unknown auth kind %q", connectorID, conn.Auth)
	}

	cred, ok, err := a.vault.Get(ctx, connectorID)
	if err != nil {
		return nil, err
	}
	if !ok || (cred.AccessToken == "" && cred.RefreshToken == "") {
		return nil, ErrNeedsAuth.With("connector_id", connectorID)
	}
	token := &oauth2.Token{
		AccessToken:  cred.AccessToken,
		RefreshToken: cred.RefreshToken,
		Expiry:       cred.Expiry,
		TokenType:    cred.TokenType,
	}
	if !force && cred.AccessToken != "" && (cred.Expiry.IsZero() || a.now().Add(refreshLeeway).Before(cred.Expiry)) {
		return token, nil
	}
	if cred.RefreshToken == "" {
		return nil, ErrNeedsAuth.With("connector_id", connectorID)
	}

	ep, err := a.resolve(ctx, conn, false)
	if err != nil {
		return nil, err
	}
	if ep.tokenURL == "" {
		return nil, ErrInvalid.Msgf("connector %s has no token endpoint", connectorID)
	}
	cfg := &oauth2.Config{
		ClientID:     firstNonEmpty(cred.ClientID, conn.OAuth.ClientID),
		ClientSecret: cred.ClientSecret,
		Endpoint:     oauth2.Endpoint{TokenURL: ep.tokenURL},
		Scopes:       connectorScopes(conn, ep),
	}
	// Expiring in the past forces the token source to refresh now.
	fresh, err := cfg.TokenSource(ctx, &oauth2.Token{
		RefreshToken: cred.RefreshToken,
		Expiry:       a.now().Add(-time.Second),
	}).Token()
	if err != nil {
		if isAuthError(err) {
			a.clearTokens(ctx, connectorID, cred)
			return nil, apperr.Wrap(apperr.ConnectorNeedsAuth, err, ErrNeedsAuth.Message).
				With("connector_id", connectorID)
		}
		return nil, errors.New("No se pudo renovar la sesión OAuth. Comprueba la conexión y vuelve a intentarlo.")
	}

	cred.AccessToken = fresh.AccessToken
	if fresh.RefreshToken != "" {
		cred.RefreshToken = fresh.RefreshToken
	}
	cred.Expiry = fresh.Expiry
	cred.TokenType = fresh.Type()
	if err := a.vault.Put(ctx, connectorID, cred); err != nil {
		return nil, err
	}
	return fresh, nil
}

// Disconnect revokes the tokens when the server exposes a revocation endpoint
// and always deletes the local credentials.
func (a *OAuthAuthorizer) Disconnect(ctx context.Context, connectorID string) error {
	if connectorID == "" {
		return ErrInvalid.Msgf("the connector id is required")
	}
	conn, connErr := a.catalog.Get(ctx, connectorID)
	if connErr != nil && !errors.Is(connErr, ErrNotFound) {
		return connErr
	}
	cred, ok, err := a.vault.Get(ctx, connectorID)
	if err != nil {
		return err
	}
	if ok && connErr == nil {
		a.revoke(ctx, conn, cred)
	}
	return a.vault.Delete(ctx, connectorID)
}

// revoke asks the authorization server to invalidate the tokens. Failures are
// ignored: forgetting the local credentials is what matters.
func (a *OAuthAuthorizer) revoke(ctx context.Context, conn Connector, cred Credential) {
	token, hint := cred.RefreshToken, "refresh_token"
	if token == "" {
		token, hint = cred.AccessToken, "access_token"
	}
	if token == "" {
		return
	}
	endpoint := conn.OAuth.RevocationEndpoint
	if endpoint == "" {
		if ep, err := a.resolve(ctx, conn, false); err == nil {
			endpoint = ep.revocationURL
		}
	}
	if endpoint == "" {
		return
	}
	form := url.Values{
		"token":           {token},
		"token_type_hint": {hint},
	}
	if id := firstNonEmpty(cred.ClientID, conn.OAuth.ClientID); id != "" {
		form.Set("client_id", id)
	}
	if cred.ClientSecret != "" {
		form.Set("client_secret", cred.ClientSecret)
	}
	reqCtx, cancel := context.WithTimeout(ctx, revocationTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := a.client.Do(req)
	if err != nil {
		return
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()
}

// resolve fills the endpoints from the connector, discovering the metadata
// when some of them are missing. needRegistration forces discovery for
// standard OAuth when a client must be registered.
func (a *OAuthAuthorizer) resolve(ctx context.Context, conn Connector, needRegistration bool) (oauthEndpoints, error) {
	ep := oauthEndpoints{
		authURL:         conn.OAuth.AuthorizationEndpoint,
		tokenURL:        conn.OAuth.TokenEndpoint,
		registrationURL: conn.OAuth.RegistrationEndpoint,
		revocationURL:   conn.OAuth.RevocationEndpoint,
		resource:        conn.OAuth.Resource,
		scopes:          conn.OAuth.Scopes,
	}
	if ep.resource == "" && conn.Auth == AuthOAuth {
		ep.resource = conn.URL
	}
	complete := ep.authURL != "" && ep.tokenURL != "" && (!needRegistration || ep.registrationURL != "")
	if complete {
		return ep, nil
	}

	discovered, err := a.discover(ctx, conn)
	if err != nil {
		if ep.authURL != "" && ep.tokenURL != "" {
			return ep, nil
		}
		return oauthEndpoints{}, err
	}
	ep.cimd = discovered.cimd
	if ep.authURL == "" {
		ep.authURL = discovered.authURL
	}
	if ep.tokenURL == "" {
		ep.tokenURL = discovered.tokenURL
	}
	if ep.registrationURL == "" {
		ep.registrationURL = discovered.registrationURL
	}
	if ep.revocationURL == "" {
		ep.revocationURL = discovered.revocationURL
	}
	if ep.resource == "" {
		ep.resource = discovered.resource
	}
	if len(ep.scopes) == 0 {
		ep.scopes = discovered.scopes
	}
	if len(ep.tokenAuthMethods) == 0 {
		ep.tokenAuthMethods = discovered.tokenAuthMethods
	}
	if ep.authURL == "" || ep.tokenURL == "" {
		return oauthEndpoints{}, ErrInvalid.Msgf("connector %s: the authorization server metadata has no endpoints", conn.ID)
	}
	return ep, nil
}

// discover runs Protected Resource Metadata (RFC 9728) and Authorization
// Server Metadata (RFC 8414 or OpenID Connect) discovery.
func (a *OAuthAuthorizer) discover(ctx context.Context, conn Connector) (oauthEndpoints, error) {
	resource := conn.OAuth.Resource
	if resource == "" {
		resource = conn.URL
	}
	challenge := a.challengeFor(conn.ID, resource)
	authServer := conn.OAuth.AuthServer
	var prm *oauthex.ProtectedResourceMetadata
	if authServer == "" {
		meta, err := a.resourceMetadata(ctx, resource, challenge.metadata)
		if err != nil {
			// Some servers publish only the authorization server metadata at
			// the resource origin; try that as a last resort.
			authServer = origin(resource)
		} else {
			prm = meta
			if len(meta.AuthorizationServers) > 0 {
				authServer = meta.AuthorizationServers[0]
			}
		}
	}
	if authServer == "" {
		return oauthEndpoints{}, ErrInvalid.Msgf("connector %s: no authorization server to discover", conn.ID)
	}
	meta, err := a.authServerMetadata(ctx, authServer)
	if err != nil {
		return oauthEndpoints{}, errors.New("No se pudo verificar el servidor OAuth. Revisa la URL del conector y los metadatos del proveedor.")
	}
	ep := oauthEndpoints{
		authURL:          meta.AuthorizationEndpoint,
		tokenURL:         meta.TokenEndpoint,
		registrationURL:  meta.RegistrationEndpoint,
		revocationURL:    meta.RevocationEndpoint,
		resource:         resource,
		cimd:             meta.ClientIDMetadataDocumentSupported,
		scopes:           challenge.scopes,
		tokenAuthMethods: meta.TokenEndpointAuthMethodsSupported,
	}
	if prm != nil {
		if ep.resource == "" {
			ep.resource = prm.Resource
		}
		if len(ep.scopes) == 0 && len(prm.ScopesSupported) == 1 {
			ep.scopes = prm.ScopesSupported
		}
	}
	return ep, nil
}

func (a *OAuthAuthorizer) resourceMetadata(ctx context.Context, resource, hint string) (*oauthex.ProtectedResourceMetadata, error) {
	var lastErr error
	candidates := protectedResourceURLs(resource)
	if hint != "" {
		candidates = append([]string{hint}, candidates...)
	}
	for _, candidate := range dedupeStrings(candidates) {
		meta, err := oauthex.GetProtectedResourceMetadata(ctx, candidate, resource, a.client)
		if err == nil {
			return meta, nil
		}
		lastErr = err
	}
	if lastErr == nil {
		lastErr = errors.New("no protected resource metadata URL")
	}
	return nil, lastErr
}

func (a *OAuthAuthorizer) authServerMetadata(ctx context.Context, authServer string) (*oauthex.AuthServerMeta, error) {
	issuer := strings.TrimSuffix(authServer, "/")
	var lastErr error
	for _, candidate := range authServerMetadataURLs(issuer) {
		meta, err := oauthex.GetAuthServerMeta(ctx, candidate, issuer, a.client)
		if err == nil && meta != nil {
			return meta, nil
		}
		if err != nil {
			lastErr = err
		}
	}
	if lastErr == nil {
		lastErr = errors.New("no authorization server metadata")
	}
	return nil, lastErr
}

// protectedResourceURLs lists the well-known URLs of RFC 9728. The path form
// comes first because it is the one the RFC defines for resources with a path.
func protectedResourceURLs(resource string) []string {
	u, err := url.Parse(resource)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return nil
	}
	base := u.Scheme + "://" + u.Host
	path := strings.TrimSuffix(u.EscapedPath(), "/")
	out := []string{base + "/.well-known/oauth-protected-resource" + path}
	out = append(out, base+"/.well-known/oauth-protected-resource")
	return dedupeStrings(out)
}

// authServerMetadataURLs lists the RFC 8414 and OpenID Connect metadata URLs.
func authServerMetadataURLs(authServer string) []string {
	u, err := url.Parse(authServer)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return nil
	}
	base := u.Scheme + "://" + u.Host
	path := strings.TrimSuffix(u.EscapedPath(), "/")
	out := []string{
		base + "/.well-known/oauth-authorization-server" + path,
		base + path + "/.well-known/openid-configuration",
	}
	return dedupeStrings(out)
}

func dedupeStrings(in []string) []string {
	seen := make(map[string]bool, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

func origin(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

func (a *OAuthAuthorizer) redirect() string {
	if a.redirectBuilder != nil {
		if uri := a.redirectBuilder(); uri != "" {
			return uri
		}
	}
	if a.redirectURI != "" {
		return a.redirectURI
	}
	return defaultRedirectURI
}

func (a *OAuthAuthorizer) consume(state string) (pendingAuth, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.dropExpiredLocked()
	p, ok := a.pending[state]
	if !ok {
		return pendingAuth{}, false
	}
	delete(a.pending, state)
	if !a.now().Before(p.expiresAt) {
		return pendingAuth{}, false
	}
	return p, true
}

func (a *OAuthAuthorizer) dropExpiredLocked() {
	now := a.now()
	for state, p := range a.pending {
		if !now.Before(p.expiresAt) {
			delete(a.pending, state)
		}
	}
}

func (a *OAuthAuthorizer) lockFor(connectorID string) *sync.Mutex {
	a.locksMu.Lock()
	defer a.locksMu.Unlock()
	lock := a.locks[connectorID]
	if lock == nil {
		lock = &sync.Mutex{}
		a.locks[connectorID] = lock
	}
	return lock
}

func (a *OAuthAuthorizer) clearTokens(ctx context.Context, connectorID string, cred Credential) {
	cred.AccessToken = ""
	cred.RefreshToken = ""
	cred.Expiry = time.Time{}
	cred.TokenType = ""
	_ = a.vault.Put(ctx, connectorID, cred)
}

func randomState() (string, error) {
	buf := make([]byte, stateBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("connectors: generate oauth state: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func connectorScopes(conn Connector, ep oauthEndpoints) []string {
	if len(conn.OAuth.Scopes) > 0 {
		return conn.OAuth.Scopes
	}
	return ep.scopes
}

func tokenEndpointAuthMethod(supported []string) string {
	for _, method := range supported {
		if method == "none" {
			return "none"
		}
	}
	for _, method := range supported {
		if method == "client_secret_post" {
			return "client_secret_post"
		}
	}
	for _, method := range supported {
		if method == "client_secret_basic" {
			return "client_secret_basic"
		}
	}
	return "none"
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

// isAuthError reports whether a token request failed because the grant is no
// longer valid and the user has to authorize again.
func isAuthError(err error) bool {
	var retrieveErr *oauth2.RetrieveError
	if !errors.As(err, &retrieveErr) {
		return false
	}
	switch retrieveErr.ErrorCode {
	case "invalid_grant", "invalid_token", "unauthorized_client":
		return true
	}
	return false
}

type resourceChallenge struct {
	resource, metadata string
	scopes             []string
	expires            time.Time
}

func validMetadataID(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Fragment == "" && len(u.Path) > 1
}

// A challenge is a short-lived hint for the same resource. Never follow a
// challenge to an unrelated host or forward the request's bearer token.
func (a *OAuthAuthorizer) recordChallenge(id, resource string, headers []string) {
	challenges, err := oauthex.ParseWWWAuthenticate(headers)
	if err != nil {
		return
	}
	for _, ch := range challenges {
		if ch.Scheme != "bearer" {
			continue
		}
		hint := ch.Params["resource_metadata"]
		u, err := url.Parse(hint)
		if err != nil || u.User != nil || u.Fragment != "" || origin(hint) != origin(resource) || (u.Scheme != "https" && !IsLoopback(hint)) {
			hint = ""
		}
		a.challenges.Store(id, resourceChallenge{resource, hint, strings.Fields(ch.Params["scope"]), a.now().Add(stateTTL)})
		return
	}
}

func (a *OAuthAuthorizer) challengeFor(id, resource string) resourceChallenge {
	if v, ok := a.challenges.Load(id); ok {
		c := v.(resourceChallenge)
		if c.resource == resource && a.now().Before(c.expires) {
			return c
		}
		a.challenges.Delete(id)
	}
	return resourceChallenge{}
}
