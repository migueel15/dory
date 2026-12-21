package connectors

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeOAuthServer is a minimal OAuth 2.1 authorization server: discovery,
// dynamic registration, authorization codes with PKCE S256, refresh and
// revocation.
type fakeOAuthServer struct {
	t   *testing.T
	srv *httptest.Server

	mu            sync.Mutex
	base          string
	codes         map[string]string // code -> code_challenge
	registrations int
	redirects     []string
	refreshes     int
	revoked       []string
	failRefresh   bool
}

func newFakeOAuthServer(t *testing.T) *fakeOAuthServer {
	t.Helper()
	f := &fakeOAuthServer{t: t, codes: make(map[string]string)}
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/oauth-protected-resource", f.protectedResource)
	mux.HandleFunc("/.well-known/oauth-protected-resource/mcp", f.protectedResource)
	mux.HandleFunc("/.well-known/oauth-authorization-server", f.authServerMetadata)
	mux.HandleFunc("/.well-known/openid-configuration", f.authServerMetadata)
	mux.HandleFunc("/register", f.register)
	mux.HandleFunc("/token", f.token)
	mux.HandleFunc("/revoke", f.revoke)
	f.srv = httptest.NewServer(mux)
	f.base = f.srv.URL
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeOAuthServer) protectedResource(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, map[string]any{
		"resource":              f.base + "/mcp",
		"authorization_servers": []string{f.base},
		"scopes_supported":      []string{"read"},
	})
}

func (f *fakeOAuthServer) authServerMetadata(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, map[string]any{
		"issuer":                                f.base,
		"authorization_endpoint":                f.base + "/authorize",
		"token_endpoint":                        f.base + "/token",
		"registration_endpoint":                 f.base + "/register",
		"revocation_endpoint":                   f.base + "/revoke",
		"code_challenge_methods_supported":      []string{"S256"},
		"token_endpoint_auth_methods_supported": []string{"client_secret_basic", "client_secret_post"},
		"response_types_supported":              []string{"code"},
		"grant_types_supported":                 []string{"authorization_code", "refresh_token"},
		"scopes_supported":                      []string{"read"},
	})
}

func (f *fakeOAuthServer) register(w http.ResponseWriter, r *http.Request) {
	var meta oauthexRegistration
	if err := json.NewDecoder(r.Body).Decode(&meta); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	f.mu.Lock()
	f.registrations++
	f.redirects = append(f.redirects, meta.RedirectURIs...)
	f.mu.Unlock()
	w.WriteHeader(http.StatusCreated)
	writeJSON(w, map[string]any{
		"client_id":                  "dcr-client",
		"client_secret":              "dcr-secret",
		"redirect_uris":              meta.RedirectURIs,
		"token_endpoint_auth_method": "client_secret_basic",
		"grant_types":                []string{"authorization_code", "refresh_token"},
	})
}

// oauthexRegistration is the part of the DCR request the fake server reads.
type oauthexRegistration struct {
	RedirectURIs []string `json:"redirect_uris"`
}

func (f *fakeOAuthServer) token(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if _, _, ok := r.BasicAuth(); !ok && r.Form.Get("client_id") != "byo-client" {
		// Everything but the BYO client authenticates with Basic.
		if r.Form.Get("client_id") == "" {
			http.Error(w, "missing client", http.StatusUnauthorized)
			return
		}
	}
	switch r.Form.Get("grant_type") {
	case "authorization_code":
		code := r.Form.Get("code")
		f.mu.Lock()
		challenge, ok := f.codes[code]
		f.mu.Unlock()
		if !ok {
			writeOAuthError(w, "invalid_grant")
			return
		}
		sum := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
		if base64.RawURLEncoding.EncodeToString(sum[:]) != challenge {
			writeOAuthError(w, "invalid_grant")
			return
		}
		writeJSON(w, map[string]any{
			"access_token":  "access-1",
			"refresh_token": "refresh-1",
			"token_type":    "Bearer",
			"expires_in":    3600,
		})
	case "refresh_token":
		f.mu.Lock()
		fail := f.failRefresh
		if !fail {
			f.refreshes++
		}
		f.mu.Unlock()
		if fail || r.Form.Get("refresh_token") != "refresh-1" {
			writeOAuthError(w, "invalid_grant")
			return
		}
		writeJSON(w, map[string]any{
			"access_token":  "access-2",
			"refresh_token": "refresh-2",
			"token_type":    "Bearer",
			"expires_in":    3600,
		})
	default:
		writeOAuthError(w, "unsupported_grant_type")
	}
}

func (f *fakeOAuthServer) revoke(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	f.mu.Lock()
	f.revoked = append(f.revoked, r.Form.Get("token"))
	f.mu.Unlock()
	w.WriteHeader(http.StatusOK)
}

func (f *fakeOAuthServer) addCode(code, challenge string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.codes[code] = challenge
}

func (f *fakeOAuthServer) refreshCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.refreshes
}

func (f *fakeOAuthServer) revokedTokens() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.revoked...)
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func writeOAuthError(w http.ResponseWriter, code string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusBadRequest)
	_, _ = io.WriteString(w, fmt.Sprintf(`{"error":%q}`, code))
}

func oauthTestConnector(url string, auth AuthKind, oauth OAuthConfig) Connector {
	return Connector{
		Slug:    "test-" + strings.ReplaceAll(string(auth), "_", "-"),
		Name:    "Test " + string(auth),
		URL:     url,
		Scope:   ScopeBoth,
		Enabled: true,
		Auth:    auth,
		OAuth:   oauth,
	}
}

// beginAndComplete runs Begin, takes the code challenge from the auth URL,
// registers a code and completes the flow.
func beginAndComplete(t *testing.T, a *OAuthAuthorizer, f *fakeOAuthServer, connectorID, code string) string {
	t.Helper()
	authURL, err := a.Begin(t.Context(), connectorID, "http://127.0.0.1:7700/connectors")
	if err != nil {
		t.Fatalf("Begin: %v", err)
	}
	u, err := url.Parse(authURL)
	if err != nil {
		t.Fatal(err)
	}
	state := u.Query().Get("state")
	if state == "" {
		t.Fatal("the authorization URL has no state")
	}
	f.addCode(code, u.Query().Get("code_challenge"))
	got, err := a.Complete(t.Context(), state, code)
	if err != nil {
		t.Fatalf("Complete: %v", err)
	}
	return got
}

func TestOAuthDiscoveryDCRAndPKCE(t *testing.T) {
	f := newFakeOAuthServer(t)
	cat := newTestCatalog(t)
	vault := newTestVault(t)
	redirect := "http://127.0.0.1:45871/api/connectors/oauth/callback"
	a := NewOAuthAuthorizer(cat, vault, WithNodeID("node-1"), WithRedirectURI(redirect))

	conn, err := cat.Save(t.Context(), oauthTestConnector(f.base+"/mcp", AuthOAuth, OAuthConfig{}))
	if err != nil {
		t.Fatal(err)
	}

	authURL, err := a.Begin(t.Context(), conn.ID, "http://127.0.0.1:7700/connectors")
	if err != nil {
		t.Fatalf("Begin: %v", err)
	}
	u, err := url.Parse(authURL)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	if len(q.Get("state")) < 32 {
		t.Fatalf("weak state %q", q.Get("state"))
	}
	if q.Get("code_challenge_method") != "S256" || q.Get("code_challenge") == "" {
		t.Fatalf("no PKCE S256 challenge: %v", q)
	}
	if q.Get("client_id") != "dcr-client" {
		t.Fatalf("client_id = %q, want the registered client", q.Get("client_id"))
	}
	if q.Get("redirect_uri") != redirect {
		t.Fatalf("redirect_uri = %q", q.Get("redirect_uri"))
	}
	if q.Get("resource") != conn.URL {
		t.Fatalf("resource = %q, want %q", q.Get("resource"), conn.URL)
	}
	if f.registrations != 1 {
		t.Fatalf("registrations = %d, want 1", f.registrations)
	}
	if len(f.redirects) != 1 || f.redirects[0] != redirect {
		t.Fatalf("registered redirects = %v", f.redirects)
	}

	cred, ok, err := vault.Get(t.Context(), conn.ID)
	if err != nil || !ok {
		t.Fatalf("vault after Begin = %v, %v", ok, err)
	}
	if cred.ClientID != "dcr-client" || cred.ClientSecret != "dcr-secret" || len(cred.RegisteredClient) == 0 {
		t.Fatalf("registered client not stored: %+v", cred)
	}

	if _, err := a.Complete(t.Context(), "bogus-state", "code-1"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("Complete error = %v, want ErrInvalid", err)
	}
	f.addCode("code-1", q.Get("code_challenge"))
	connectorID, err := a.Complete(t.Context(), q.Get("state"), "code-1")
	if err != nil {
		t.Fatalf("Complete: %v", err)
	}
	if connectorID != conn.ID {
		t.Fatalf("Complete returned %q, want %q", connectorID, conn.ID)
	}
	if _, err := a.Complete(t.Context(), q.Get("state"), "code-1"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("Complete error = %v, want ErrInvalid", err)
	}

	cred, _, err = vault.Get(t.Context(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if cred.AccessToken != "access-1" || cred.RefreshToken != "refresh-1" || cred.TokenType != "Bearer" || cred.Expiry.IsZero() {
		t.Fatalf("tokens not stored: %+v", cred)
	}
	if cred.ClientID != "dcr-client" || cred.ClientSecret != "dcr-secret" {
		t.Fatalf("client credentials were lost: %+v", cred)
	}
	got, err := cat.Get(t.Context(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.OwnerNode != "node-1" {
		t.Fatalf("owner node = %q, want node-1", got.OwnerNode)
	}

	token, err := a.Token(t.Context(), conn.ID)
	if err != nil {
		t.Fatalf("Token: %v", err)
	}
	if token.AccessToken != "access-1" || token.Type() != "Bearer" {
		t.Fatalf("token = %+v", token)
	}

	// The state expires after the TTL even before being consumed.
	now := time.Now()
	a.now = func() time.Time { return now }
	authURL, err = a.Begin(t.Context(), conn.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	expired := mustQuery(t, authURL)
	if expired.Get("state") == "" {
		t.Fatal("missing state")
	}
	f.addCode("code-2", expired.Get("code_challenge"))
	now = now.Add(stateTTL + time.Minute)
	if _, err := a.Complete(t.Context(), expired.Get("state"), "code-2"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("Complete error = %v, want ErrInvalid", err)
	}
}

func TestOAuthBYOGoogleFlow(t *testing.T) {
	f := newFakeOAuthServer(t)
	cat := newTestCatalog(t)
	vault := newTestVault(t)
	a := NewOAuthAuthorizer(cat, vault, WithRedirectURI("http://127.0.0.1:45871/api/connectors/oauth/callback"))

	conn, err := cat.Save(t.Context(), oauthTestConnector(f.base+"/mcp", AuthBYOOAuth, OAuthConfig{
		AuthServer: f.base,
		Scopes:     []string{"scope-a", "scope-b"},
	}))
	if err != nil {
		t.Fatal(err)
	}

	// Without the user's client secret the flow cannot start.
	if _, err := a.Begin(t.Context(), conn.ID, ""); err == nil {
		t.Fatal("Begin succeeded without BYO credentials")
	}

	if err := vault.Put(t.Context(), conn.ID, Credential{ClientID: "byo-client", ClientSecret: "byo-secret"}); err != nil {
		t.Fatal(err)
	}
	authURL, err := a.Begin(t.Context(), conn.ID, "http://127.0.0.1:7700/connectors")
	if err != nil {
		t.Fatalf("Begin: %v", err)
	}
	q := mustQuery(t, authURL)
	if q.Get("client_id") != "byo-client" {
		t.Fatalf("client_id = %q", q.Get("client_id"))
	}
	if q.Get("access_type") != "offline" || q.Get("prompt") != "consent" {
		t.Fatalf("google offline consent parameters missing: %v", q)
	}
	if q.Get("scope") != "scope-a scope-b" {
		t.Fatalf("scope = %q", q.Get("scope"))
	}
	if f.registrations != 0 {
		t.Fatal("BYO flow must not register a dynamic client")
	}

	f.addCode("code-byo", q.Get("code_challenge"))
	if _, err := a.Complete(t.Context(), q.Get("state"), "code-byo"); err != nil {
		t.Fatalf("Complete: %v", err)
	}
	cred, _, err := vault.Get(t.Context(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if cred.AccessToken != "access-1" || cred.RefreshToken != "refresh-1" ||
		cred.ClientID != "byo-client" || cred.ClientSecret != "byo-secret" {
		t.Fatalf("BYO credentials not preserved: %+v", cred)
	}
	token, err := a.Token(t.Context(), conn.ID)
	if err != nil || token.AccessToken != "access-1" {
		t.Fatalf("Token = %+v, %v", token, err)
	}
}

func TestOAuthTokenRefresh(t *testing.T) {
	f := newFakeOAuthServer(t)
	cat := newTestCatalog(t)
	vault := newTestVault(t)
	a := NewOAuthAuthorizer(cat, vault, WithRedirectURI("http://127.0.0.1:45871/api/connectors/oauth/callback"))
	conn, err := cat.Save(t.Context(), oauthTestConnector(f.base+"/mcp", AuthOAuth, OAuthConfig{}))
	if err != nil {
		t.Fatal(err)
	}
	beginAndComplete(t, a, f, conn.ID, "code-1")

	cred, _, err := vault.Get(t.Context(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	cred.AccessToken = "stale"
	cred.Expiry = time.Now().Add(30 * time.Second)
	if err := vault.Put(t.Context(), conn.ID, cred); err != nil {
		t.Fatal(err)
	}

	token, err := a.Token(t.Context(), conn.ID)
	if err != nil {
		t.Fatalf("Token: %v", err)
	}
	if token.AccessToken != "access-2" || token.RefreshToken != "refresh-2" {
		t.Fatalf("token not refreshed: %+v", token)
	}
	cred, _, err = vault.Get(t.Context(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if cred.AccessToken != "access-2" || cred.RefreshToken != "refresh-2" || cred.ClientID != "dcr-client" {
		t.Fatalf("refreshed token not persisted: %+v", cred)
	}

	// A second stale token with concurrent callers refreshes only once.
	cred.AccessToken = "stale"
	cred.RefreshToken = "refresh-1"
	cred.Expiry = time.Now().Add(30 * time.Second)
	if err := vault.Put(t.Context(), conn.ID, cred); err != nil {
		t.Fatal(err)
	}
	before := f.refreshCount()
	var wg sync.WaitGroup
	errs := make(chan error, 5)
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			token, err := a.Token(t.Context(), conn.ID)
			if err == nil && (token == nil || token.AccessToken != "access-2") {
				err = errors.New("missing refreshed access token")
			}
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Errorf("concurrent Token: %v", err)
		}
	}
	if got := f.refreshCount() - before; got != 1 {
		t.Fatalf("refreshes = %d, want exactly 1", got)
	}
}

func TestOAuthRefreshInvalidGrant(t *testing.T) {
	f := newFakeOAuthServer(t)
	cat := newTestCatalog(t)
	vault := newTestVault(t)
	a := NewOAuthAuthorizer(cat, vault, WithRedirectURI("http://127.0.0.1:45871/api/connectors/oauth/callback"))
	conn, err := cat.Save(t.Context(), oauthTestConnector(f.base+"/mcp", AuthOAuth, OAuthConfig{}))
	if err != nil {
		t.Fatal(err)
	}
	beginAndComplete(t, a, f, conn.ID, "code-1")

	f.mu.Lock()
	f.failRefresh = true
	f.mu.Unlock()

	cred, ok, err := vault.Get(t.Context(), conn.ID)
	if err != nil || !ok {
		t.Fatalf("vault before refresh: found=%v err=%v", ok, err)
	}
	cred.AccessToken = "stale"
	cred.Expiry = time.Now().Add(30 * time.Second)
	if err := vault.Put(t.Context(), conn.ID, cred); err != nil {
		t.Fatal(err)
	}

	if _, err := a.Token(t.Context(), conn.ID); !errors.Is(err, ErrNeedsAuth) {
		t.Fatalf("Token error = %v, want ErrNeedsAuth", err)
	}
	cred, _, err = vault.Get(t.Context(), conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if cred.AccessToken != "" || cred.RefreshToken != "" {
		t.Fatalf("rejected tokens were not cleared: %+v", cred)
	}
	if cred.ClientID != "dcr-client" || cred.ClientSecret != "dcr-secret" {
		t.Fatalf("client credentials were lost: %+v", cred)
	}
	if _, err := a.Token(t.Context(), conn.ID); !errors.Is(err, ErrNeedsAuth) {
		t.Fatalf("Token after clearing = %v, want ErrNeedsAuth", err)
	}
}

func TestOAuthDisconnectRevokesAndClears(t *testing.T) {
	f := newFakeOAuthServer(t)
	cat := newTestCatalog(t)
	vault := newTestVault(t)
	a := NewOAuthAuthorizer(cat, vault, WithRedirectURI("http://127.0.0.1:45871/api/connectors/oauth/callback"))
	conn, err := cat.Save(t.Context(), oauthTestConnector(f.base+"/mcp", AuthOAuth, OAuthConfig{}))
	if err != nil {
		t.Fatal(err)
	}
	beginAndComplete(t, a, f, conn.ID, "code-1")

	if err := a.Disconnect(t.Context(), conn.ID); err != nil {
		t.Fatalf("Disconnect: %v", err)
	}
	revoked := f.revokedTokens()
	if len(revoked) != 1 || revoked[0] != "refresh-1" {
		t.Fatalf("revoked = %v, want the refresh token", revoked)
	}
	if _, ok, err := vault.Get(t.Context(), conn.ID); err != nil || ok {
		t.Fatalf("vault after Disconnect = %v, %v", ok, err)
	}
	if err := a.Disconnect(t.Context(), conn.ID); err != nil {
		t.Fatalf("second Disconnect: %v", err)
	}
}

func TestOAuthTokenBearerAndNone(t *testing.T) {
	cat := newTestCatalog(t)
	vault := newTestVault(t)
	a := NewOAuthAuthorizer(cat, vault)

	none, err := cat.Save(t.Context(), oauthTestConnector("https://example.com/mcp", AuthNone, OAuthConfig{}))
	if err != nil {
		t.Fatal(err)
	}
	if token, err := a.Token(t.Context(), none.ID); err != nil || token != nil {
		t.Fatalf("Token(none) = %+v, %v", token, err)
	}

	bearer, err := cat.Save(t.Context(), oauthTestConnector("https://example.com/mcp2", AuthBearer, OAuthConfig{}))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Token(t.Context(), bearer.ID); !errors.Is(err, ErrNeedsAuth) {
		t.Fatalf("Token(bearer without token) = %v, want ErrNeedsAuth", err)
	}
	if err := vault.Put(t.Context(), bearer.ID, Credential{BearerToken: "static"}); err != nil {
		t.Fatal(err)
	}
	token, err := a.Token(t.Context(), bearer.ID)
	if err != nil || token.AccessToken != "static" {
		t.Fatalf("Token(bearer) = %+v, %v", token, err)
	}
}

func mustQuery(t *testing.T, raw string) url.Values {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return u.Query()
}

func TestOAuthEnableOnOriginatingPort(t *testing.T) {
	f := newFakeOAuthServer(t)
	cat := newTestCatalog(t)
	a := NewOAuthAuthorizer(cat, newTestVault(t), WithNodeID("owner"))
	c := oauthTestConnector(f.base+"/mcp", AuthOAuth, OAuthConfig{})
	c.Enabled = false
	c.OwnerNode = "owner"
	c, err := cat.Save(t.Context(), c)
	if err != nil {
		t.Fatal(err)
	}
	link, err := a.BeginAndEnable(t.Context(), c.ID, 8456)
	if err != nil {
		t.Fatal(err)
	}
	q := mustQuery(t, link)
	if got := q.Get("redirect_uri"); got != "http://127.0.0.1:8456/api/connectors/oauth/callback" {
		t.Fatal(got)
	}
	f.addCode("ok", q.Get("code_challenge"))
	if _, err := a.Complete(t.Context(), q.Get("state"), "ok"); err != nil {
		t.Fatal(err)
	}
	got, err := cat.Get(t.Context(), c.ID)
	if err != nil || !got.Enabled || got.OwnerNode != "owner" {
		t.Fatal(got, err)
	}
}
