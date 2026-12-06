package connectors

import (
	"net/url"
)

// Preset is a ready-made connector definition offered when adding one. Its
// fields are only defaults: the user may edit the URL and the scope.
type Preset struct {
	Slug        string      `json:"slug"`
	Name        string      `json:"name"`
	Icon        string      `json:"icon,omitempty"`
	Description string      `json:"description,omitempty"`
	URL         string      `json:"url"`
	Scope       Scope       `json:"scope"`
	Auth        AuthKind    `json:"auth"`
	OAuth       OAuthConfig `json:"oauth,omitempty"`
}

var presets = []Preset{
	{
		Slug:        "notion",
		Name:        "Notion",
		Icon:        "notion",
		Description: "Páginas, bases de datos y búsqueda de tu espacio de Notion.",
		URL:         "https://mcp.notion.com/mcp",
		Scope:       ScopeBoth,
		Auth:        AuthOAuth,
	},
	{
		Slug:        "linear",
		Name:        "Linear",
		Icon:        "linear",
		Description: "Incidencias, proyectos y ciclos de Linear.",
		URL:         "https://mcp.linear.app/mcp",
		Scope:       ScopeBoth,
		Auth:        AuthOAuth,
	},
	{
		Slug:        "figma",
		Name:        "Figma",
		Icon:        "figma",
		Description: "Archivos de diseño, componentes y comentarios de Figma.",
		URL:         "https://mcp.figma.com/mcp",
		Scope:       ScopeCode,
		Auth:        AuthOAuth,
	},
	{
		Slug:        "sentry",
		Name:        "Sentry",
		Icon:        "sentry",
		Description: "Errores, incidencias y trazas de Sentry.",
		URL:         "https://mcp.sentry.dev/mcp",
		Scope:       ScopeCode,
		Auth:        AuthOAuth,
	},
	{
		Slug:        "google-calendar",
		Name:        "Google Calendar",
		Icon:        "calendar",
		Description: "Eventos y calendarios con tus propias credenciales de Google Cloud.",
		URL:         "https://calendarmcp.googleapis.com/mcp/v1",
		Scope:       ScopeChat,
		Auth:        AuthBYOOAuth,
		OAuth:       googleOAuth("https://www.googleapis.com/auth/calendar"),
	},
	{
		Slug:        "gmail",
		Name:        "Gmail",
		Icon:        "mail",
		Description: "Mensajes y etiquetas de Gmail con tus propias credenciales.",
		URL:         "https://gmailmcp.googleapis.com/mcp/v1",
		Scope:       ScopeChat,
		Auth:        AuthBYOOAuth,
		OAuth:       googleOAuth("https://www.googleapis.com/auth/gmail.modify"),
	},
	{
		Slug:        "google-drive",
		Name:        "Google Drive",
		Icon:        "drive",
		Description: "Archivos y carpetas de Google Drive con tus propias credenciales.",
		URL:         "https://drivemcp.googleapis.com/mcp/v1",
		Scope:       ScopeBoth,
		Auth:        AuthBYOOAuth,
		OAuth:       googleOAuth("https://www.googleapis.com/auth/drive"),
	},
	{
		Slug:        "custom",
		Name:        "Personalizado",
		Icon:        "plug",
		Description: "Cualquier servidor MCP remoto indicando su URL.",
		Scope:       ScopeBoth,
		Auth:        AuthNone,
	},
}

// googleOAuth is the public part of a Google OAuth app with no client id: the
// user brings their own in the BYO flow.
func googleOAuth(scope string) OAuthConfig {
	return OAuthConfig{
		AuthServer:            "https://accounts.google.com",
		Scopes:                []string{scope},
		AuthorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
		TokenEndpoint:         "https://oauth2.googleapis.com/token",
		RevocationEndpoint:    "https://oauth2.googleapis.com/revoke",
	}
}

// Presets returns the predefined connectors.
func Presets() []Preset {
	out := make([]Preset, len(presets))
	copy(out, presets)
	for i := range out {
		out[i].OAuth.Scopes = append([]string(nil), presets[i].OAuth.Scopes...)
	}
	return out
}

// PresetBySlug finds a predefined connector.
func PresetBySlug(slug string) (Preset, bool) {
	for _, p := range Presets() {
		if p.Slug == slug {
			return p, true
		}
	}
	return Preset{}, false
}

// Connector builds the connector definition of a preset, enabled by default.
// The owner node and the credentials are filled in when it is saved.
func (p Preset) Connector() Connector {
	return Connector{
		Slug:    p.Slug,
		Name:    p.Name,
		Icon:    p.Icon,
		URL:     p.URL,
		Scope:   p.Scope,
		Enabled: true,
		Auth:    p.Auth,
		Preset:  p.Slug,
		OAuth:   p.OAuth,
	}
}

// Validate checks a preset, including its slug and OAuth metadata.
func (p Preset) Validate() error {
	if err := ValidateSlug(p.Slug); err != nil {
		return err
	}
	if p.Name == "" {
		return ErrInvalid.Msgf("preset %s: the name is required", p.Slug)
	}
	if !p.Scope.Valid() {
		return ErrInvalid.Msgf("preset %s: unknown scope %q", p.Slug, p.Scope)
	}
	if !p.Auth.Valid() {
		return ErrInvalid.Msgf("preset %s: unknown auth kind %q", p.Slug, p.Auth)
	}
	// "Personalizado" starts without a URL; the user supplies one.
	if p.URL == "" && p.Slug != "custom" {
		return ErrInvalid.Msgf("preset %s: the url is required", p.Slug)
	}
	if p.URL != "" {
		parsed, err := url.Parse(p.URL)
		if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
			return ErrInvalid.Msgf("preset %s: invalid url %q", p.Slug, p.URL)
		}
	}
	switch p.Auth {
	case AuthBYOOAuth:
		if p.OAuth.AuthServer == "" {
			return ErrInvalid.Msgf("preset %s: the auth server is required", p.Slug)
		}
		if len(p.OAuth.Scopes) == 0 {
			return ErrInvalid.Msgf("preset %s: at least one scope is required", p.Slug)
		}
	case AuthOAuth, AuthBearer:
		if p.URL == "" {
			return ErrInvalid.Msgf("preset %s: the url is required", p.Slug)
		}
	}
	return nil
}
