package api

import (
	"context"
	"encoding/json"
	"fmt"
	"html"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/connectors"
)

// ConnectorView is the catalog definition of a connector plus the state this
// node observes. It never carries a secret: only whether one is stored.
type ConnectorView struct {
	connectors.Connector
	Status          string     `json:"status"`
	ToolCount       int        `json:"tool_count"`
	LastError       string     `json:"last_error,omitempty"`
	Connected       bool       `json:"connected"`
	LocalAuth       bool       `json:"local_auth"`
	HasClientSecret bool       `json:"has_client_secret"`
	ExpiresAt       *time.Time `json:"expires_at,omitempty"`
	RedirectURI     string     `json:"redirect_uri,omitempty"`
}

// ConnectorPresets is the gallery offered when adding a connector, together
// with the loopback callback this node registers with the OAuth servers.
type ConnectorPresets struct {
	Presets     []connectors.Preset `json:"presets"`
	RedirectURI string              `json:"redirect_uri"`
}

// connectorCredentialsRequest is write-only: the values go straight to the
// encrypted vault and are never echoed back.
type connectorCredentialsRequest struct {
	ClientID     string `json:"client_id"`
	ClientSecret string `json:"client_secret"`
	BearerToken  string `json:"bearer_token"`
}

type connectorCredentialsResponse struct {
	OK              bool `json:"ok"`
	HasClientSecret bool `json:"has_client_secret"`
}

// mountConnectors serves the connector catalog, its authorization flows and
// the gateway test. Secrets never leave the vault.
func (s *Server) mountConnectors(mux *http.ServeMux) {
	// Only callbacks for a flow initiated here can be relayed.
	var pending sync.Map
	mux.HandleFunc("POST /api/nodes/{node}/connectors/{id}/activate", func(w http.ResponseWriter, r *http.Request) {
		node := r.PathValue("node")
		if node == "local" || node == s.Node.ID {
			s.activateConnector(w, r, 0)
			return
		}
		u, err := url.Parse(s.ConnectorRedirectURI)
		if err != nil || s.PeerClient == nil {
			s.connectorsUnavailable(w, r)
			return
		}
		port, err := strconv.ParseUint(u.Port(), 10, 16)
		if err != nil || port == 0 {
			s.connectorsUnavailable(w, r)
			return
		}
		var out struct {
			AuthURL   string `json:"auth_url,omitempty"`
			Connected bool   `json:"connected,omitempty"`
		}
		path := "/peer/v2/connectors/" + url.PathEscape(r.PathValue("id")) + "/activate"
		if err := s.PeerClient.Call(r.Context(), node, http.MethodPost, path, map[string]uint16{"port": uint16(port)}, &out); err != nil {
			writeErr(w, r, err)
			return
		}
		if out.AuthURL != "" {
			authURL, err := url.Parse(out.AuthURL)
			if err != nil || authURL.Query().Get("state") == "" {
				writeErr(w, r, connectors.ErrInvalid.Msgf("missing authorization state"))
				return
			}
			state := authURL.Query().Get("state")
			pending.Store(state, node)
			time.AfterFunc(10*time.Minute, func() { pending.Delete(state) })
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("GET /api/nodes/{node}/connector-discovery", s.onNode(s.discovery))
	mux.HandleFunc("POST /api/nodes/{node}/connector-discovery", s.onNode(s.discovery))
	mux.HandleFunc("GET /api/connectors/{id}/ui-resource", func(w http.ResponseWriter, r *http.Request) {
		if s.ConnectorGateway == nil {
			s.connectorsUnavailable(w, r)
			return
		}
		uri := r.URL.Query().Get("uri")
		if uri == "" {
			writeErr(w, r, connectors.ErrInvalid.Msgf("missing ui resource uri"))
			return
		}
		res, err := s.ConnectorGateway.ReadResource(r.Context(), r.PathValue("id"), uri)
		if err != nil {
			writeErr(w, r, connectorFailure(err))
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "sandbox allow-scripts allow-forms allow-popups")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(wrapUIResourceHTML(res.HTML)))
	})
	mux.HandleFunc("GET /api/connectors/{id}/tools", func(w http.ResponseWriter, r *http.Request) {
		if s.ConnectorGateway == nil {
			s.connectorsUnavailable(w, r)
			return
		}
		id := r.PathValue("id")
		all, err := s.ConnectorGateway.Tools(r.Context(), connectors.ScopeBoth)
		if err != nil {
			writeErr(w, r, connectorFailure(err))
			return
		}
		var out []connectors.Tool
		for _, t := range all {
			if t.Connector == id {
				out = append(out, t)
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"tools": out})
	})
	mux.HandleFunc("POST /api/connectors/{id}/call", func(w http.ResponseWriter, r *http.Request) {
		if s.ConnectorGateway == nil {
			s.connectorsUnavailable(w, r)
			return
		}
		var in struct {
			Tool      string          `json:"tool"`
			Arguments json.RawMessage `json:"arguments,omitempty"`
		}
		if !decode(w, r, &in) {
			return
		}
		if strings.TrimSpace(in.Tool) == "" {
			writeErr(w, r, connectors.ErrInvalid.Msgf("missing tool name"))
			return
		}
		res, err := s.ConnectorGateway.Call(r.Context(), r.PathValue("id"), in.Tool, in.Arguments)
		if err != nil {
			writeErr(w, r, connectorFailure(err))
			return
		}
		writeJSON(w, http.StatusOK, res)
	})
	mux.HandleFunc("GET /api/connectors", func(w http.ResponseWriter, r *http.Request) {
		if s.ConnectorCatalog == nil {
			s.connectorsUnavailable(w, r)
			return
		}
		list, err := s.ConnectorCatalog.List(r.Context())
		if err != nil {
			writeErr(w, r, err)
			return
		}
		status := map[string]connectors.ConnectorStatus{}
		if s.ConnectorGateway != nil {
			for _, st := range s.ConnectorGateway.Status(r.Context()) {
				status[st.ConnectorID] = st
			}
		}
		out := make([]ConnectorView, 0, len(list))
		for _, conn := range list {
			view := ConnectorView{
				Connector:   conn,
				Status:      status[conn.ID].Status,
				ToolCount:   status[conn.ID].Tools,
				LastError:   status[conn.ID].LastError,
				Connected:   status[conn.ID].Status == connectors.StatusConnected,
				LocalAuth:   conn.Auth == connectors.AuthNone,
				RedirectURI: s.ConnectorRedirectURI,
			}
			if s.ConnectorVault != nil {
				cred, ok, err := s.ConnectorVault.Get(r.Context(), conn.ID)
				if err != nil {
					writeErr(w, r, err)
					return
				}
				if ok {
					view.HasClientSecret = cred.ClientSecret != ""
					if conn.Auth == connectors.AuthBearer {
						view.LocalAuth = cred.BearerToken != ""
					} else if conn.Auth == connectors.AuthOAuth || conn.Auth == connectors.AuthBYOOAuth {
						view.LocalAuth = cred.AccessToken != "" || cred.RefreshToken != ""
					}
					if !cred.Expiry.IsZero() {
						expiry := cred.Expiry
						view.ExpiresAt = &expiry
					}
				}
			}
			if icon := s.serverIcon(conn.ID); icon != "" {
				view.Icon = icon
			}
			out = append(out, view)
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("GET /api/connectors/presets", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, ConnectorPresets{Presets: connectors.Presets(), RedirectURI: s.ConnectorRedirectURI})
	})
	registryClient := s.ConnectorRegistry
	if registryClient == nil {
		registryClient = connectors.NewRegistryClient()
	}
	mux.HandleFunc("GET /api/connectors/catalog", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		limit, _ := strconv.Atoi(q.Get("limit"))
		resp := registryClient.Search(r.Context(), connectors.CatalogQuery{
			Query:        q.Get("q"),
			Transport:    q.Get("transport"),
			Auth:         q.Get("auth"),
			VerifiedOnly: q.Get("verified") == "true",
			Cursor:       q.Get("cursor"),
			Limit:        limit,
		})
		resp.RedirectURI = s.ConnectorRedirectURI
		writeJSON(w, http.StatusOK, resp)
	})
	createConnector := func(w http.ResponseWriter, r *http.Request) {
		if s.ConnectorCatalog == nil {
			s.connectorsUnavailable(w, r)
			return
		}
		var request struct {
			connectors.Connector
			Stdio      *connectors.StdioConfig `json:"stdio"`
			Authorized bool                    `json:"authorize_stdio"`
		}
		if !decode(w, r, &request) {
			return
		}
		in := request.Connector
		if request.Stdio != nil || strings.TrimSpace(in.URL) == connectors.StdioURL {
			media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if media != "application/json" || r.Header.Get("Sec-Fetch-Site") == "cross-site" || r.PathValue("node") != "" ||
				!request.Authorized || !request.Stdio.Valid() || in.Auth != connectors.AuthNone ||
				in.URL != connectors.StdioURL || s.ConnectorVault == nil {
				writeErr(w, r, connectors.ErrInvalid.Msgf("stdio requires explicit local authorization"))
				return
			}
			in.Enabled = false
		}
		if in.ID != "" {
			writeErr(w, r, connectors.ErrInvalid.Msgf("a new connector must not carry an id"))
			return
		}
		if connectors.IsLoopback(in.URL) {
			in.OwnerNode = s.Node.ID
		}
		out, err := s.ConnectorCatalog.Save(r.Context(), in)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		if request.Stdio != nil {
			if err := s.ConnectorVault.Put(r.Context(), out.ID, connectors.Credential{Stdio: request.Stdio}); err != nil {
				_ = s.ConnectorCatalog.Archive(context.WithoutCancel(r.Context()), out.ID)
				writeErr(w, r, err)
				return
			}
		}
		s.connectorInvalidate(out.ID)
		s.connectorChanged(out.ID)
		writeJSON(w, http.StatusCreated, s.connectorView(r, out))
	}
	mux.HandleFunc("POST /api/connectors", createConnector)
	mux.HandleFunc("POST /api/nodes/{node}/connectors", s.onNode(createConnector))
	mux.HandleFunc("PUT /api/connectors/{id}", func(w http.ResponseWriter, r *http.Request) {
		if s.ConnectorCatalog == nil {
			s.connectorsUnavailable(w, r)
			return
		}
		var in connectors.Connector
		if !decode(w, r, &in) {
			return
		}
		in.ID = r.PathValue("id")
		if connectors.IsLoopback(in.URL) {
			previous, err := s.ConnectorCatalog.Get(r.Context(), in.ID)
			if err != nil {
				writeErr(w, r, err)
				return
			}
			in.OwnerNode = s.Node.ID
			if connectors.IsLoopback(previous.URL) && previous.OwnerNode != "" {
				in.OwnerNode = previous.OwnerNode
			}
		}
		out, err := s.ConnectorCatalog.Save(r.Context(), in)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		s.connectorInvalidate(out.ID)
		s.connectorChanged(out.ID)
		writeJSON(w, http.StatusOK, s.connectorView(r, out))
	})
	mux.HandleFunc("DELETE /api/connectors/{id}", func(w http.ResponseWriter, r *http.Request) {
		if s.ConnectorCatalog == nil {
			s.connectorsUnavailable(w, r)
			return
		}
		id := r.PathValue("id")
		if err := s.ConnectorCatalog.Archive(r.Context(), id); err != nil {
			writeErr(w, r, err)
			return
		}
		if s.ConnectorVault != nil {
			if err := s.ConnectorVault.Delete(r.Context(), id); err != nil {
				writeErr(w, r, err)
				return
			}
		}
		s.connectorInvalidate(id)
		s.connectorChanged(id)
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("PUT /api/connectors/{id}/enabled", func(w http.ResponseWriter, r *http.Request) {
		if s.ConnectorCatalog == nil {
			s.connectorsUnavailable(w, r)
			return
		}
		var body struct {
			Enabled bool `json:"enabled"`
		}
		if !decode(w, r, &body) {
			return
		}
		id := r.PathValue("id")
		if err := s.ConnectorCatalog.SetEnabled(r.Context(), id, body.Enabled); err != nil {
			writeErr(w, r, err)
			return
		}
		conn, err := s.ConnectorCatalog.Get(r.Context(), id)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		s.connectorInvalidate(id)
		s.connectorChanged(id)
		writeJSON(w, http.StatusOK, s.connectorView(r, conn))
	})
	mux.HandleFunc("PUT /api/connectors/{id}/credentials", s.connectorCredentials)
	mux.HandleFunc("PUT /api/nodes/{node}/connectors/{id}/credentials", s.onNode(s.connectorCredentials))
	mux.HandleFunc("POST /api/connectors/{id}/connect", func(w http.ResponseWriter, r *http.Request) {
		if s.ConnectorAuth == nil {
			s.connectorsUnavailable(w, r)
			return
		}
		authURL, err := s.ConnectorAuth.Begin(r.Context(), r.PathValue("id"), "")
		if err != nil {
			writeErr(w, r, connectorAuthFailure(err))
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"auth_url": authURL})
	})
	mux.HandleFunc("GET /api/connectors/oauth/callback", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		state := q.Get("state")
		owner, relay := pending.LoadAndDelete(state)
		if !relay || q.Get("error") != "" {
			s.connectorCallback(w, r)
			return
		}
		var out struct{ ID string }
		err := s.PeerClient.Call(r.Context(), owner.(string), http.MethodPost, "/peer/v2/connectors/oauth/complete", map[string]string{"state": state, "code": q.Get("code")}, &out)
		if err != nil {
			connectorPage(w, http.StatusBadGateway, "No se pudo completar la autorización", apperr.Format(err))
			return
		}
		s.connectorInvalidate(out.ID)
		s.connectorChanged(out.ID)
		connectorPage(w, http.StatusOK, "Conector conectado", "Ya puedes usar sus herramientas desde Dory.")
	})
	mux.HandleFunc("POST /api/connectors/{id}/disconnect", func(w http.ResponseWriter, r *http.Request) {
		if s.ConnectorAuth == nil {
			s.connectorsUnavailable(w, r)
			return
		}
		id := r.PathValue("id")
		if err := s.ConnectorAuth.Disconnect(r.Context(), id); err != nil {
			writeErr(w, r, connectorAuthFailure(err))
			return
		}
		s.connectorInvalidate(id)
		s.connectorChanged(id)
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /api/connectors/{id}/test", func(w http.ResponseWriter, r *http.Request) {
		if s.ConnectorGateway == nil {
			s.connectorsUnavailable(w, r)
			return
		}
		id := r.PathValue("id")
		tools, err := s.ConnectorGateway.Test(r.Context(), id)
		if err != nil {
			writeErr(w, r, connectorFailure(err))
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "tools": tools, "count": len(tools)})
	})
}

// connectorCredentials stores the write-only credentials of a connector in
// the local vault, updates its public client id and makes this the owner node.
func (s *Server) connectorCredentials(w http.ResponseWriter, r *http.Request) {
	if s.ConnectorCatalog == nil || s.ConnectorVault == nil {
		s.connectorsUnavailable(w, r)
		return
	}
	id := r.PathValue("id")
	conn, err := s.ConnectorCatalog.Get(r.Context(), id)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if connectors.IsLoopback(conn.URL) && conn.OwnerNode != "" && conn.OwnerNode != s.Node.ID {
		writeErr(w, r, connectors.ErrInvalid.Msgf("configure local credentials on the owner node"))
		return
	}
	var in connectorCredentialsRequest
	if !decode(w, r, &in) {
		return
	}
	cred, _, err := s.ConnectorVault.Get(r.Context(), id)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	switch conn.Auth {
	case connectors.AuthBYOOAuth:
		clientID := strings.TrimSpace(in.ClientID)
		if clientID == "" {
			clientID = cred.ClientID
		}
		if in.ClientSecret != "" {
			cred.ClientSecret = in.ClientSecret
		}
		if clientID == "" || cred.ClientSecret == "" {
			writeErr(w, r, connectors.ErrCredentials.Msgf("connector %s needs its client id and client secret", id))
			return
		}
		cred.ClientID = clientID
		conn.OAuth.ClientID = clientID
	case connectors.AuthBearer:
		token := strings.TrimSpace(in.BearerToken)
		if token == "" {
			writeErr(w, r, connectors.ErrCredentials.Msgf("connector %s needs a bearer token", id))
			return
		}
		cred.BearerToken = token
	default:
		writeErr(w, r, connectors.ErrInvalid.Msgf("connector %s does not accept credentials", id))
		return
	}
	if err := s.ConnectorVault.Put(r.Context(), id, cred); err != nil {
		writeErr(w, r, err)
		return
	}
	if s.Node.ID != "" && conn.OwnerNode == "" {
		conn.OwnerNode = s.Node.ID
	}
	if _, err := s.ConnectorCatalog.Save(r.Context(), conn); err != nil {
		writeErr(w, r, err)
		return
	}
	s.connectorInvalidate(id)
	s.connectorChanged(id)
	writeJSON(w, http.StatusOK, connectorCredentialsResponse{OK: true, HasClientSecret: cred.ClientSecret != ""})
}

// connectorCallback finishes the OAuth flow. It is reachable without a user
// session because the browser comes here from the authorization server; the
// one-time state of the flow is the proof that the request belongs to it.
func (s *Server) connectorCallback(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	if reason := query.Get("error"); reason != "" {
		detail := reason
		if description := query.Get("error_description"); description != "" {
			detail += ": " + description
		}
		connectorPage(w, http.StatusBadRequest, "No se pudo conectar el conector", detail)
		return
	}
	if s.ConnectorAuth == nil {
		connectorPage(w, http.StatusServiceUnavailable, "No se pudo conectar el conector", "este nodo no tiene conectores configurados")
		return
	}
	id, err := s.ConnectorAuth.Complete(r.Context(), query.Get("state"), query.Get("code"))
	if err != nil {
		connectorPage(w, http.StatusBadRequest, "No se pudo conectar el conector", apperr.Format(connectorAuthFailure(err)))
		return
	}
	s.connectorInvalidate(id)
	s.connectorChanged(id)
	connectorPage(w, http.StatusOK, "Conector conectado", "Ya puedes usar sus herramientas desde Dory.")
}

// ConnectorPeerHandler serves the tools and calls of the connectors this node
// owns to paired nodes. It mounts under /peer/v2/connectors/{id}, next to the
// rest of the peer protocol.
func (s *Server) ConnectorPeerHandler() http.Handler {
	if s.ConnectorGateway == nil {
		return nil
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /peer/v2/connectors/{id}/activate", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Port uint16 }
		if !decode(w, r, &in) {
			return
		}
		s.activateConnector(w, r, in.Port)
	})
	mux.HandleFunc("POST /peer/v2/connectors/oauth/complete", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ State, Code string }
		if !decode(w, r, &in) {
			return
		}
		if s.ConnectorAuth == nil {
			s.connectorsUnavailable(w, r)
			return
		}
		id, err := s.ConnectorAuth.Complete(r.Context(), in.State, in.Code)
		if err != nil {
			writeErr(w, r, connectorAuthFailure(err))
			return
		}
		s.connectorInvalidate(id)
		s.connectorChanged(id)
		writeJSON(w, http.StatusOK, map[string]string{"id": id})
	})
	mux.HandleFunc("GET /peer/v2/connectors/{id}/tools", func(w http.ResponseWriter, r *http.Request) {
		tools, err := s.ConnectorGateway.Test(connectors.FromPeer(r.Context()), r.PathValue("id"))
		if err != nil {
			writeErr(w, r, connectorFailure(err))
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"tools": tools, "icon": s.serverIcon(r.PathValue("id"))})
	})
	mux.HandleFunc("POST /peer/v2/connectors/{id}/call", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Tool      string          `json:"tool"`
			Arguments json.RawMessage `json:"arguments,omitempty"`
		}
		if !decode(w, r, &in) {
			return
		}
		res, err := s.ConnectorGateway.Call(connectors.FromPeer(r.Context()), r.PathValue("id"), in.Tool, in.Arguments)
		if err != nil {
			writeErr(w, r, connectorFailure(err))
			return
		}
		writeJSON(w, http.StatusOK, res)
	})
	mux.HandleFunc("POST /peer/v2/connectors/{id}/resource", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			URI string `json:"uri"`
		}
		if !decode(w, r, &in) {
			return
		}
		res, err := s.ConnectorGateway.ReadResource(connectors.FromPeer(r.Context()), r.PathValue("id"), in.URI)
		if err != nil {
			writeErr(w, r, connectorFailure(err))
			return
		}
		writeJSON(w, http.StatusOK, res)
	})
	return mux
}

// connectorView builds the view of one connector with the state of the node.
func (s *Server) connectorView(r *http.Request, conn connectors.Connector) ConnectorView {
	view := ConnectorView{Connector: conn, RedirectURI: s.ConnectorRedirectURI}
	if s.ConnectorGateway != nil {
		for _, st := range s.ConnectorGateway.Status(r.Context()) {
			if st.ConnectorID == conn.ID {
				view.Status = st.Status
				view.ToolCount = st.Tools
				view.LastError = st.LastError
				view.Connected = st.Status == connectors.StatusConnected
				break
			}
		}
	}
	if s.ConnectorVault != nil {
		if cred, ok, err := s.ConnectorVault.Get(r.Context(), conn.ID); err == nil && ok {
			view.HasClientSecret = cred.ClientSecret != ""
			if !cred.Expiry.IsZero() {
				expiry := cred.Expiry
				view.ExpiresAt = &expiry
			}
		}
	}
	return view
}

func (s *Server) connectorInvalidate(id string) {
	if s.ConnectorGateway != nil {
		s.ConnectorGateway.Invalidate(id)
	}
}

func (s *Server) connectorChanged(id string) {
	if s.Events != nil {
		s.Events.Notify(Change{Entity: "connector", ID: id})
	}
}

func (s *Server) connectorsUnavailable(w http.ResponseWriter, r *http.Request) {
	writeErr(w, r, apperr.New(apperr.Unavailable, "this node does not manage connectors").With("reason", "no_connectors"))
}

// connectorAuthFailure keeps a domain error and wraps anything else as an
// authorization failure, whose detail the user can actually read.
func connectorAuthFailure(err error) error {
	if apperr.As(err) != nil {
		return err
	}
	return apperr.Wrap(apperr.ConnectorOAuthFailed, err, "the authorization flow failed").With("detail", err.Error())
}

// connectorFailure keeps a domain error (a missing token, an unknown
// connector) and wraps any other upstream failure with its detail.
const uiResourceCookieShim = `<script>(function(){try{void document.cookie}catch(e){var c="";Object.defineProperty(document,"cookie",{configurable:true,get:function(){return c},set:function(v){var p=String(v).split(";")[0];if(!p)return;var i=p.indexOf("=");if(i<0)return;var k=p.slice(0,i).trim(),m={};c.split(";").forEach(function(x){var j=x.indexOf("=");if(j>0)m[x.slice(0,j).trim()]=x.slice(j+1).trim()});m[k]=p.slice(i+1).trim();c=Object.keys(m).map(function(k){return k+"="+m[k]}).join("; ")}})}})();</script>`

// wrapUIResourceHTML ensures standards mode and shims document.cookie in
// sandboxed iframes (which lack allow-same-origin) so third-party widgets that
// read cookies during render do not crash with SecurityError.
func wrapUIResourceHTML(raw string) string {
	trimmed := strings.TrimSpace(raw)
	lower := strings.ToLower(trimmed)
	if idx := strings.Index(lower, "<head>"); idx >= 0 {
		at := idx + len("<head>")
		return trimmed[:at] + uiResourceCookieShim + trimmed[at:]
	}
	if strings.HasPrefix(lower, "<!doctype") {
		return trimmed + uiResourceCookieShim
	}
	return "<!DOCTYPE html>" + uiResourceCookieShim + trimmed
}

func connectorFailure(err error) error {
	if apperr.As(err) != nil {
		return err
	}
	return apperr.Wrap(apperr.Upstream, err, "the connector request failed").With("detail", err.Error())
}

// connectorPage answers the browser that comes back from the authorization
// server: a minimal page that says what happened and closes the window.
func connectorPage(w http.ResponseWriter, status int, title, detail string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	fmt.Fprintf(w, `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>%s · Dory</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;color:#1c1c1e;background:#f6f6f7}
main{max-width:26rem;padding:2rem;text-align:center}
h1{font-size:1.25rem;margin:0 0 .75rem}
p{margin:0;color:#5c5c61;line-height:1.5;white-space:pre-wrap}
</style>
</head>
<body>
<main>
<h1>%s</h1>
<p>%s</p>
</main>
<script>setTimeout(function () { window.close(); }, 1800);</script>
</body>
</html>
`, html.EscapeString(title), html.EscapeString(title), html.EscapeString(detail))
}

func (s *Server) serverIcon(id string) string {
	if g, ok := s.ConnectorGateway.(interface{ ServerIcon(string) string }); ok {
		return g.ServerIcon(id)
	}
	return ""
}

// activateConnector probes on the importing node so loopback URLs and vault
// credentials are resolved there, even before the catalog has replicated.
func (s *Server) activateConnector(w http.ResponseWriter, r *http.Request, callbackPort uint16) {
	if s.ConnectorCatalog == nil || s.ConnectorGateway == nil {
		s.connectorsUnavailable(w, r)
		return
	}
	ctx := r.Context()
	c, err := s.ConnectorCatalog.Get(ctx, r.PathValue("id"))
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if c.ArchivedAt != nil || c.OwnerNode != "" && c.OwnerNode != s.Node.ID {
		writeErr(w, r, connectors.ErrInvalid.Msgf("activate on the importing node"))
		return
	}
	_, err = s.ConnectorGateway.Test(ctx, c.ID)
	if err == nil {
		if err = s.ConnectorCatalog.SetEnabled(ctx, c.ID, true); err != nil {
			writeErr(w, r, err)
			return
		}
		s.connectorChanged(c.ID)
		writeJSON(w, http.StatusOK, map[string]bool{"connected": true})
		return
	}
	if c.URL == connectors.StdioURL || c.Auth == connectors.AuthBearer || !connectors.IsUnauthorized(err) && apperr.CodeOf(err) != apperr.ConnectorNeedsAuth && apperr.CodeOf(err) != apperr.Unauthorized {
		writeErr(w, r, connectorFailure(err))
		return
	}
	if s.ConnectorAuth == nil {
		s.connectorsUnavailable(w, r)
		return
	}
	if c.Auth == connectors.AuthNone {
		c.Auth = connectors.AuthOAuth
		if _, err = s.ConnectorCatalog.Save(ctx, c); err != nil {
			writeErr(w, r, err)
			return
		}
		s.connectorInvalidate(c.ID)
		s.connectorChanged(c.ID)
	}
	auth, ok := s.ConnectorAuth.(interface {
		BeginAndEnable(context.Context, string, uint16) (string, error)
	})
	if !ok {
		s.connectorsUnavailable(w, r)
		return
	}
	authURL, err := auth.BeginAndEnable(ctx, c.ID, callbackPort)
	if err != nil {
		writeErr(w, r, connectorAuthFailure(err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"auth_url": authURL})
}
