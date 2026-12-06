package connectors

import (
	"errors"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/oplog"
)

func newTestCatalog(t *testing.T) *SQLCatalog {
	t.Helper()
	db := openTestDB(t)
	log, err := oplog.Open(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	return NewCatalog(data.New(db, log))
}

func sampleConnector() Connector {
	return Connector{
		Slug:    "my-notion",
		Name:    "My Notion",
		Icon:    "notion",
		URL:     "https://mcp.notion.com/mcp",
		Scope:   ScopeBoth,
		Enabled: true,
		Auth:    AuthOAuth,
		Preset:  "notion",
		OAuth: OAuthConfig{
			AuthServer: "https://auth.notion.com",
			Scopes:     []string{"read", "write"},
			ClientID:   "public-client",
		},
	}
}

func TestCatalogCRUD(t *testing.T) {
	cat := newTestCatalog(t)
	ctx := t.Context()

	created, err := cat.Save(ctx, sampleConnector())
	if err != nil {
		t.Fatal(err)
	}
	if created.ID == "" || created.CreatedAt.IsZero() || created.UpdatedAt.IsZero() {
		t.Fatalf("created connector has no identity or timestamps: %+v", created)
	}
	if !created.Enabled {
		t.Fatal("new connector must be enabled")
	}
	if len(created.OAuth.Scopes) != 2 || created.OAuth.ClientID != "public-client" {
		t.Fatalf("oauth config lost: %+v", created.OAuth)
	}

	list, err := cat.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].ID != created.ID {
		t.Fatalf("List = %+v", list)
	}

	got, err := cat.Get(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Slug != "my-notion" {
		t.Fatalf("Get slug = %q", got.Slug)
	}
	bySlug, err := cat.GetBySlug(ctx, "MY-NOTION")
	if err != nil {
		t.Fatal(err)
	}
	if bySlug.ID != created.ID {
		t.Fatalf("GetBySlug id = %q", bySlug.ID)
	}

	created.Name = "Renamed"
	created.Scope = ScopeCode
	updated, err := cat.Save(ctx, created)
	if err != nil {
		t.Fatal(err)
	}
	if updated.ID != created.ID || updated.Name != "Renamed" || updated.Scope != ScopeCode {
		t.Fatalf("update = %+v", updated)
	}

	if err := cat.SetEnabled(ctx, created.ID, false); err != nil {
		t.Fatal(err)
	}
	got, err = cat.Get(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Enabled {
		t.Fatal("SetEnabled(false) did not persist")
	}

	if err := cat.Archive(ctx, created.ID); err != nil {
		t.Fatal(err)
	}
	list, err = cat.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 0 {
		t.Fatalf("archived connector still listed: %+v", list)
	}
	if _, err := cat.Get(ctx, created.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get archived = %v", err)
	}
	if _, err := cat.GetBySlug(ctx, "my-notion"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetBySlug archived = %v", err)
	}
}

func TestCatalogSlugValidation(t *testing.T) {
	cat := newTestCatalog(t)
	ctx := t.Context()

	bad := []string{"", "has__double", "_leading", "trailing_", "has space_in", "Upper"}
	for _, slug := range bad {
		c := sampleConnector()
		c.Slug = slug
		if slug == "Upper" {
			// Normalization lowercases it, so it is valid.
			if _, err := cat.Save(ctx, c); err != nil {
				t.Fatalf("slug %q: %v", slug, err)
			}
			continue
		}
		if _, err := cat.Save(ctx, c); !errors.Is(err, ErrInvalid) {
			t.Fatalf("slug %q: got %v, want invalid", slug, err)
		}
	}
}

func TestCatalogNormalizesSlug(t *testing.T) {
	cat := newTestCatalog(t)
	c := sampleConnector()
	c.Slug = "  My  Notion "
	// Spaces become one hyphen; the double space collapses to one.
	created, err := cat.Save(t.Context(), c)
	if err != nil {
		t.Fatal(err)
	}
	if created.Slug != "my-notion" {
		t.Fatalf("slug = %q", created.Slug)
	}
}

func TestCatalogValidatesFields(t *testing.T) {
	cat := newTestCatalog(t)
	cases := []struct {
		name string
		edit func(*Connector)
	}{
		{"empty name", func(c *Connector) { c.Name = " " }},
		{"bad url", func(c *Connector) { c.URL = "not a url" }},
		{"relative url", func(c *Connector) { c.URL = "/mcp" }},
		{"bad scope", func(c *Connector) { c.Scope = Scope("team") }},
		{"bad auth", func(c *Connector) { c.Auth = AuthKind("magic") }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := sampleConnector()
			tc.edit(&c)
			if _, err := cat.Save(t.Context(), c); !errors.Is(err, ErrInvalid) {
				t.Fatalf("got %v, want invalid", err)
			}
		})
	}
}

func TestCatalogSlugConflictKeepsUniqueSlugs(t *testing.T) {
	cat := newTestCatalog(t)
	ctx := t.Context()
	first, err := cat.Save(ctx, sampleConnector())
	if err != nil {
		t.Fatal(err)
	}
	second := sampleConnector()
	second.Name = "Another"
	if _, err := cat.Save(ctx, second); err != nil {
		t.Fatal(err)
	}
	// The replicated unique rule keeps one slug and renames the newcomer.
	list, err := cat.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 {
		t.Fatalf("List = %d connectors, want 2", len(list))
	}
	if list[0].Slug == list[1].Slug {
		t.Fatalf("duplicate slug %q kept", list[0].Slug)
	}
	if _, err := cat.GetBySlug(ctx, first.Slug); err != nil {
		t.Fatalf("first slug lost: %v", err)
	}
}

func TestScopeMatches(t *testing.T) {
	cases := []struct {
		connector, target Scope
		want              bool
	}{
		{ScopeChat, ScopeChat, true},
		{ScopeChat, ScopeCode, false},
		{ScopeCode, ScopeChat, false},
		{ScopeCode, ScopeCode, true},
		{ScopeBoth, ScopeChat, true},
		{ScopeBoth, ScopeCode, true},
		{ScopeChat, ScopeBoth, true},
	}
	for _, tc := range cases {
		if got := tc.connector.Matches(tc.target); got != tc.want {
			t.Errorf("%s.Matches(%s) = %v, want %v", tc.connector, tc.target, got, tc.want)
		}
	}
}
