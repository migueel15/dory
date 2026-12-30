package cloudflare

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"html/template"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"golang.org/x/oauth2"
)

// scopes requested on consent; the registered OAuth client must declare the
// same ones. No offline_access: tokens are never refreshed.
//
//   - workers-scripts.admin ("Workers Admin"): creating and deleting a Worker
//     needs the Admin role, Editor only updates existing ones.
//     https://developers.cloudflare.com/workers/authorization/workers/
//   - account-settings.read: for GET /accounts, not confirmed by official
//     documentation.
var scopes = []string{"workers-scripts.admin", "account-settings.read"}

const (
	listenAddr   = "127.0.0.1:8977"
	callbackPath = "/oauth/callback"
	consentTTL   = 10 * time.Minute
)

var errState = errors.New("cloudflare: unknown, used or expired authorization state")

// OAuth runs the authorization code flow with PKCE as a public client. Only one
// authorization is pending at a time.
type OAuth struct {
	ClientID  string
	Endpoints Endpoints
	HTTP      *http.Client

	addr string // listener address, replaced in tests
	ttl  time.Duration

	mu      sync.Mutex
	pending *session
}

type session struct {
	state, verifier string
	done            func(string, error)
	ctx             context.Context
	cancel          context.CancelFunc
	server          *http.Server
	listener        net.Listener
	timer           *time.Timer
	used, finished  bool // guarded by OAuth.mu
}

// NewOAuth returns an OAuth flow for the given public client.
func NewOAuth(clientID string, e Endpoints, c *http.Client) *OAuth {
	return &OAuth{ClientID: clientID, Endpoints: e, HTTP: boundedClient(c), addr: listenAddr, ttl: consentTTL}
}

func (o *OAuth) config() *oauth2.Config {
	return &oauth2.Config{
		ClientID:    o.ClientID,
		RedirectURL: RedirectURI,
		Scopes:      scopes,
		Endpoint: oauth2.Endpoint{
			AuthURL:   o.Endpoints.AuthURL,
			TokenURL:  o.Endpoints.TokenURL,
			AuthStyle: oauth2.AuthStyleInParams,
		},
	}
}

// Begin replaces any pending authorization, opens the one-shot loopback
// listener and returns the consent URL. done is called exactly once, on its own
// goroutine. ctx does not bound the flow, which outlives the calling request:
// use Cancel. A busy port is not an error, CompleteURL still works.
func (o *OAuth) Begin(ctx context.Context, done func(token string, err error)) (string, error) {
	if o.ClientID == "" {
		return "", errors.New("cloudflare: no OAuth client id configured")
	}
	if done == nil {
		return "", errors.New("cloudflare: done is required")
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("cloudflare: generate state: %w", err)
	}
	s := &session{
		state:    base64.RawURLEncoding.EncodeToString(buf),
		verifier: oauth2.GenerateVerifier(),
		done:     done,
	}
	s.ctx, s.cancel = context.WithCancel(context.WithoutCancel(ctx))

	o.Cancel()
	ln, listenErr := net.Listen("tcp4", o.addr)

	o.mu.Lock()
	previous := o.pending
	if listenErr == nil {
		s.listener = ln
		s.server = serveCallback(ln, func(ctx context.Context, q url.Values) error { return o.complete(ctx, s, q) })
	}
	o.pending = s
	s.timer = time.AfterFunc(o.ttl, func() { o.finish(s, "", context.DeadlineExceeded) })
	o.mu.Unlock()
	if previous != nil {
		o.finish(previous, "", context.Canceled)
	}
	return o.config().AuthCodeURL(s.state, oauth2.S256ChallengeOption(s.verifier)), nil
}

// Cancel aborts the pending authorization, if any.
func (o *OAuth) Cancel() {
	o.mu.Lock()
	s := o.pending
	o.mu.Unlock()
	if s != nil {
		o.finish(s, "", context.Canceled)
	}
}

// finish closes the session and delivers its result once. It reports false when
// the session had already finished.
func (o *OAuth) finish(s *session, token string, err error) bool {
	o.mu.Lock()
	if s.finished {
		o.mu.Unlock()
		return false
	}
	s.finished = true
	if o.pending == s {
		o.pending = nil
	}
	s.timer.Stop()
	o.mu.Unlock()

	s.cancel()
	if s.server != nil {
		closeCallback(s.listener, s.server)
	}
	go s.done(token, err)
	return true
}

// CompleteURL finishes the pending authorization from a pasted return URL.
func (o *OAuth) CompleteURL(ctx context.Context, callbackURL string) error {
	u, err := url.Parse(strings.TrimSpace(callbackURL))
	if err != nil || u.Scheme != "http" || u.Host != listenAddr || u.Path != callbackPath || u.User != nil {
		// The parse error is dropped on purpose: it would echo the code.
		return errors.New("cloudflare: not the authorization return URL")
	}
	o.mu.Lock()
	s := o.pending
	o.mu.Unlock()
	if s == nil {
		return errState
	}
	return o.complete(ctx, s, u.Query())
}

func (o *OAuth) complete(ctx context.Context, s *session, q url.Values) error {
	o.mu.Lock()
	// A wrong state does not consume the session, so a stray request cannot
	// abort the user's consent.
	if s.finished || s.used || subtle.ConstantTimeCompare([]byte(q.Get("state")), []byte(s.state)) != 1 {
		o.mu.Unlock()
		return errState
	}
	s.used = true
	o.mu.Unlock()

	token, err := o.exchange(ctx, s, q)
	if !o.finish(s, token, err) {
		// Cancelled or expired meanwhile: nobody will use this token.
		if token != "" {
			rctx, cancel := context.WithTimeout(context.Background(), requestTimeout)
			defer cancel()
			_ = o.Revoke(rctx, token)
		}
		return context.Canceled
	}
	return err
}

func (o *OAuth) exchange(ctx context.Context, s *session, q url.Values) (string, error) {
	switch code := q.Get("error"); {
	case code == "access_denied":
		return "", ErrDenied
	case code != "":
		return "", fmt.Errorf("cloudflare: authorization failed: %s", clip(code, 64))
	}
	code := q.Get("code")
	if code == "" {
		return "", errors.New("cloudflare: the return URL has no code")
	}
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, oauth2.HTTPClient, o.HTTP), requestTimeout)
	defer cancel()
	defer context.AfterFunc(s.ctx, cancel)()
	tok, err := o.config().Exchange(ctx, code, oauth2.VerifierOption(s.verifier))
	if err != nil {
		// RetrieveError carries the raw body; keep only the status and code.
		var re *oauth2.RetrieveError
		if errors.As(err, &re) {
			status := 0
			if re.Response != nil {
				status = re.Response.StatusCode
			}
			return "", fmt.Errorf("cloudflare: token exchange failed (HTTP %d %s)", status, clip(re.ErrorCode, 64))
		}
		return "", errors.New("cloudflare: token exchange failed")
	}
	return tok.AccessToken, nil
}

var page = template.Must(template.New("page").Parse(`<!doctype html>
<html lang="es"><meta charset="utf-8"><title>Dory</title>
<body style="font-family:system-ui;margin:3rem"><h1>{{.Title}}</h1><p>{{.Text}}</p></body></html>`))

// Catch listens for the consent return on this machine when the flow runs on
// another node, and hands the whole return URL to complete. stop frees the port.
// A busy port is not an error: the user can still paste the URL.
func Catch(complete func(ctx context.Context, callbackURL string) error) (stop func()) {
	return catch(listenAddr, complete)
}

func catch(addr string, complete func(ctx context.Context, callbackURL string) error) (stop func()) {
	ln, err := net.Listen("tcp4", addr)
	if err != nil {
		return func() {}
	}
	server := serveCallback(ln, func(ctx context.Context, q url.Values) error {
		return complete(ctx, RedirectURI+"?"+q.Encode())
	})
	return sync.OnceFunc(func() { closeCallback(ln, server) })
}

func serveCallback(ln net.Listener, complete func(context.Context, url.Values) error) *http.Server {
	server := &http.Server{Handler: callbackHandler(complete), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, MaxHeaderBytes: 16 << 10}
	server.SetKeepAlivesEnabled(false)
	go func() { _ = server.Serve(ln) }()
	return server
}

// closeCallback frees the port right away and lets the last answer finish.
func closeCallback(ln net.Listener, server *http.Server) {
	_ = ln.Close()
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if server.Shutdown(ctx) != nil {
			_ = server.Close()
		}
	}()
}

func callbackHandler(complete func(context.Context, url.Values) error) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != listenAddr {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if r.URL.Path != callbackPath {
			http.NotFound(w, r)
			return
		}
		if r.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		status := http.StatusOK
		data := struct{ Title, Text string }{"Autorización completada", "Ya puedes cerrar esta ventana y volver a Dory."}
		// The exchange must survive the browser closing the connection.
		if err := complete(context.WithoutCancel(r.Context()), r.URL.Query()); err != nil {
			status = http.StatusBadRequest
			data.Title, data.Text = "No se pudo autorizar", "Vuelve a Dory e inténtalo de nuevo."
			if errors.Is(err, ErrDenied) {
				data.Title = "Autorización rechazada"
			}
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
		w.WriteHeader(status)
		_ = page.Execute(w, data)
	})
}

// Revoke invalidates a token.
func (o *OAuth) Revoke(ctx context.Context, token string) error {
	form := url.Values{"token": {token}, "token_type_hint": {"access_token"}, "client_id": {o.ClientID}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, o.Endpoints.RevokeURL, strings.NewReader(form.Encode()))
	if err != nil {
		return errors.New("cloudflare: invalid revocation URL")
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := o.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("cloudflare: revoke token: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("cloudflare: revoke token: HTTP %d", res.StatusCode)
	}
	return nil
}
