// Package connectors keeps the catalog of remote MCP servers Dory exposes to
// every harness, the OAuth flows that authorize them and the gateway that
// proxies their tools. Definitions replicate through the oplog; the tokens of
// each connector stay encrypted in the owner node.
package connectors

import (
	"context"
	"encoding/json"
	"time"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
	"golang.org/x/oauth2"

	"github.com/migueel15/dory/internal/apperr"
)

// Scope says where a connector is available: personal threads (chat),
// project threads (code) or both.
type Scope string

const (
	ScopeChat Scope = "chat"
	ScopeCode Scope = "code"
	ScopeBoth Scope = "both"
)

// Valid reports whether s is a known scope.
func (s Scope) Valid() bool {
	switch s {
	case ScopeChat, ScopeCode, ScopeBoth:
		return true
	}
	return false
}

// Matches reports whether a connector with scope s is available in target.
// "both" matches every target and a "both" target accepts every connector.
func (s Scope) Matches(target Scope) bool {
	if s == ScopeBoth || target == ScopeBoth {
		return true
	}
	return s == target
}

// AuthKind is how a connector authenticates against its upstream.
type AuthKind string

const (
	// AuthNone is a public MCP server.
	AuthNone AuthKind = "none"
	// AuthOAuth is standard OAuth 2.1 with discovery, DCR and PKCE.
	AuthOAuth AuthKind = "oauth"
	// AuthBYOOAuth uses the user's own OAuth application (Google).
	AuthBYOOAuth AuthKind = "byo_oauth"
	// AuthBearer needs a static bearer token supplied by the user.
	AuthBearer AuthKind = "bearer"
)

// Valid reports whether a is a known auth kind.
func (a AuthKind) Valid() bool {
	switch a {
	case AuthNone, AuthOAuth, AuthBYOOAuth, AuthBearer:
		return true
	}
	return false
}

// OAuthConfig is the public part of an OAuth setup. It never carries a client
// secret: that one is a credential stored in the vault of the owner node.
type OAuthConfig struct {
	AuthServer            string   `json:"auth_server,omitempty"`
	Scopes                []string `json:"scopes,omitempty"`
	ClientID              string   `json:"client_id,omitempty"`
	AuthorizationEndpoint string   `json:"authorization_endpoint,omitempty"`
	TokenEndpoint         string   `json:"token_endpoint,omitempty"`
	RegistrationEndpoint  string   `json:"registration_endpoint,omitempty"`
	RevocationEndpoint    string   `json:"revocation_endpoint,omitempty"`
	Resource              string   `json:"resource,omitempty"`
	RedirectURI           string   `json:"redirect_uri,omitempty"`
}

// Connector is the replicated definition of a remote MCP server.
type Connector struct {
	ID         string      `json:"id"`
	Slug       string      `json:"slug"`
	Name       string      `json:"name"`
	Icon       string      `json:"icon"`
	URL        string      `json:"url"`
	Scope      Scope       `json:"scope"`
	Enabled    bool        `json:"enabled"`
	Auth       AuthKind    `json:"auth"`
	Preset     string      `json:"preset"`
	OwnerNode  string      `json:"owner_node"`
	OAuth      OAuthConfig `json:"oauth"`
	CreatedAt  time.Time   `json:"created_at"`
	UpdatedAt  time.Time   `json:"updated_at"`
	ArchivedAt *time.Time  `json:"archived_at,omitempty"`
}

// Credential holds the secrets of one connector. It is only ever written to
// and read from the encrypted local vault of the owner node.
type Credential struct {
	Stdio            *StdioConfig    `json:"stdio,omitempty"`
	ClientID         string          `json:"client_id,omitempty"`
	ClientSecret     string          `json:"client_secret,omitempty"`
	AccessToken      string          `json:"access_token,omitempty"`
	RefreshToken     string          `json:"refresh_token,omitempty"`
	Expiry           time.Time       `json:"expiry,omitempty"`
	TokenType        string          `json:"token_type,omitempty"`
	RegisteredClient json.RawMessage `json:"registered_client,omitempty"`
	BearerToken      string          `json:"bearer_token,omitempty"`
}

// Catalog is the CRUD of the replicated connector definitions.
type Catalog interface {
	List(ctx context.Context) ([]Connector, error)
	Get(ctx context.Context, id string) (Connector, error)
	GetBySlug(ctx context.Context, slug string) (Connector, error)
	Save(ctx context.Context, c Connector) (Connector, error)
	SetEnabled(ctx context.Context, id string, enabled bool) error
	Archive(ctx context.Context, id string) error
}

// Vault keeps the encrypted credentials of this node.
type Vault interface {
	Put(ctx context.Context, connectorID string, c Credential) error
	Get(ctx context.Context, connectorID string) (Credential, bool, error)
	Delete(ctx context.Context, connectorID string) error
	HasSecret(ctx context.Context, connectorID string) (bool, error)
}

// Authorizer runs the OAuth 2.1 flow and hands out valid access tokens.
type Authorizer interface {
	// Begin discovers the metadata, registers the client when needed and
	// returns the authorization URL with a one-time state and PKCE challenge.
	Begin(ctx context.Context, connectorID, returnURL string) (authURL string, err error)
	// Complete exchanges the authorization code and stores the credentials.
	Complete(ctx context.Context, state, code string) (connectorID string, err error)
	// Token returns a valid token, refreshing it shortly before it expires.
	Token(ctx context.Context, connectorID string) (*oauth2.Token, error)
	// Disconnect forgets the credentials and revokes them when possible.
	Disconnect(ctx context.Context, connectorID string) error
}

// ToolAnnotations carries MCP tool hints used by the MCP Apps host to
// decide whether a UI-initiated call needs user confirmation.
type ToolAnnotations struct {
	Title           string `json:"title,omitempty"`
	ReadOnlyHint    *bool  `json:"read_only_hint,omitempty"`
	DestructiveHint *bool  `json:"destructive_hint,omitempty"`
	IdempotentHint  *bool  `json:"idempotent_hint,omitempty"`
}

// Tool is one tool of a connector, namespaced as <slug>__<tool>.
type Tool struct {
	Connector     string           `json:"connector"`
	Name          string           `json:"name"`
	Title         string           `json:"title,omitempty"`
	Description   string           `json:"description"`
	InputSchema   json.RawMessage  `json:"input_schema,omitempty"`
	UIResourceURI string           `json:"ui_resource_uri,omitempty"`
	UITitle       string           `json:"ui_title,omitempty"`
	UIVisibility  []string         `json:"ui_visibility,omitempty"`
	Annotations   *ToolAnnotations `json:"annotations,omitempty"`
}

// UIResource is an HTML MCP App resource (ui://...) returned by an upstream connector.
type UIResource struct {
	URI      string `json:"uri"`
	MIMEType string `json:"mime_type"`
	HTML     string `json:"html"`
}

// Connector statuses reported by the gateway.
const (
	StatusConnected = "connected"
	StatusNeedsAuth = "needs_auth"
	StatusError     = "error"
	StatusDisabled  = "disabled"
)

// ConnectorStatus is the observable state of one connector on this node.
type ConnectorStatus struct {
	ConnectorID string `json:"connector_id"`
	Slug        string `json:"slug"`
	Status      string `json:"status"`
	Tools       int    `json:"tools"`
	OwnerNode   string `json:"owner_node,omitempty"`
	LastError   string `json:"last_error,omitempty"`
}

// Gateway aggregates the tools of every enabled connector of the given scope
// and proxies calls to the upstream, locally or through the owner node.
type Gateway interface {
	Tools(ctx context.Context, scope Scope) ([]Tool, error)
	Call(ctx context.Context, connectorID, tool string, args json.RawMessage) (*sdk.CallToolResult, error)
	ReadResource(ctx context.Context, connectorID, uri string) (*UIResource, error)
	// Test forgets the cached tools of a connector, connects to it and lists
	// them again.
	Test(ctx context.Context, connectorID string) ([]Tool, error)
	Status(ctx context.Context) []ConnectorStatus
	// Invalidate forgets the cached tool list of a connector.
	Invalidate(connectorID string)
	// InvalidateAll forgets every cached tool list.
	InvalidateAll()
	// CatalogVersion changes when the connectors or the cache change.
	CatalogVersion() uint64
}

// ScopeResolver decides the scope of a thread. An empty thread id is an
// external client without a thread and resolves to ScopeBoth.
type ScopeResolver func(ctx context.Context, threadID string) Scope

// ErrInvalid wraps validation problems of the catalog.
var ErrInvalid = apperr.New(apperr.ConnectorInvalid, "invalid connector")

// ErrNotFound reports a connector that does not exist or is archived.
var ErrNotFound = apperr.New(apperr.ConnectorNotFound, "connector not found")

// ErrCredentials reports that a connector is missing the credentials its auth
// kind needs before the flow can start.
var ErrCredentials = apperr.New(apperr.ConnectorCredentialsMissing, "connector credentials are missing")

// ErrOAuthFailed reports that the authorization flow failed in a way the user
// cannot fix by repeating it without checking the upstream.
var ErrOAuthFailed = apperr.New(apperr.ConnectorOAuthFailed, "connector authorization failed")
