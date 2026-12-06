package connectors

import (
	"testing"
)

func TestPresetsAreValid(t *testing.T) {
	seen := map[string]bool{}
	presets := Presets()
	if len(presets) == 0 {
		t.Fatal("no presets")
	}
	for _, p := range presets {
		if seen[p.Slug] {
			t.Fatalf("duplicate preset slug %q", p.Slug)
		}
		seen[p.Slug] = true
		if err := p.Validate(); err != nil {
			t.Errorf("preset %s: %v", p.Slug, err)
		}
		c := p.Connector()
		if c.Slug != p.Slug || c.Name != p.Name || c.Auth != p.Auth || c.Scope != p.Scope {
			t.Errorf("preset %s builds a different connector: %+v", p.Slug, c)
		}
		if !c.Enabled || c.Preset != p.Slug {
			t.Errorf("preset %s connector defaults: %+v", p.Slug, c)
		}
	}
}

func TestGooglePresetsAreBYO(t *testing.T) {
	for _, slug := range []string{"google-calendar", "gmail", "google-drive"} {
		p, ok := PresetBySlug(slug)
		if !ok {
			t.Fatalf("missing preset %s", slug)
		}
		if p.Auth != AuthBYOOAuth {
			t.Errorf("%s auth = %s, want byo_oauth", slug, p.Auth)
		}
		if p.OAuth.AuthServer != "https://accounts.google.com" {
			t.Errorf("%s auth server = %q", slug, p.OAuth.AuthServer)
		}
		if len(p.OAuth.Scopes) == 0 {
			t.Errorf("%s has no scopes", slug)
		}
		if p.OAuth.ClientID != "" {
			t.Errorf("%s ships a client id; BYO must be empty", slug)
		}
		if p.URL == "" {
			t.Errorf("%s has no MCP url", slug)
		}
	}
}

func TestStandardPresetsUseOAuth(t *testing.T) {
	for _, slug := range []string{"notion", "linear", "figma", "sentry"} {
		p, ok := PresetBySlug(slug)
		if !ok {
			t.Fatalf("missing preset %s", slug)
		}
		if p.Auth != AuthOAuth {
			t.Errorf("%s auth = %s, want oauth", slug, p.Auth)
		}
		if p.URL == "" {
			t.Errorf("%s has no MCP url", slug)
		}
	}
}

func TestCustomPreset(t *testing.T) {
	p, ok := PresetBySlug("custom")
	if !ok {
		t.Fatal("missing custom preset")
	}
	if p.URL != "" || p.Auth != AuthNone {
		t.Fatalf("custom = %+v", p)
	}
}

func TestPresetValidateRejectsBadValues(t *testing.T) {
	cases := []struct {
		name string
		p    Preset
	}{
		{"bad slug", Preset{Slug: "Bad Slug", Name: "X", URL: "https://example.com", Scope: ScopeBoth, Auth: AuthNone}},
		{"no name", Preset{Slug: "x", URL: "https://example.com", Scope: ScopeBoth, Auth: AuthNone}},
		{"bad scope", Preset{Slug: "x", Name: "X", URL: "https://example.com", Scope: Scope("team"), Auth: AuthNone}},
		{"bad auth", Preset{Slug: "x", Name: "X", URL: "https://example.com", Scope: ScopeBoth, Auth: AuthKind("magic")}},
		{"no url", Preset{Slug: "x", Name: "X", Scope: ScopeBoth, Auth: AuthNone}},
		{"invalid url", Preset{Slug: "x", Name: "X", URL: "ftp://example.com", Scope: ScopeBoth, Auth: AuthNone}},
		{"byo without auth server", Preset{Slug: "x", Name: "X", URL: "https://example.com", Scope: ScopeBoth, Auth: AuthBYOOAuth, OAuth: OAuthConfig{Scopes: []string{"s"}}}},
		{"byo without scopes", Preset{Slug: "x", Name: "X", URL: "https://example.com", Scope: ScopeBoth, Auth: AuthBYOOAuth, OAuth: OAuthConfig{AuthServer: "https://auth.example.com"}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if err := tc.p.Validate(); err == nil {
				t.Fatalf("preset %+v should be invalid", tc.p)
			}
		})
	}
}

func TestPresetBySlugUnknown(t *testing.T) {
	if _, ok := PresetBySlug("does-not-exist"); ok {
		t.Fatal("unknown preset found")
	}
}
