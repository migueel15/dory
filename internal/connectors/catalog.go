package connectors

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/data"
)

// slugPattern is the shape of a connector slug. A double underscore is not
// allowed because it separates <slug>__<tool> in namespaced tools.
var slugPattern = func(s string) bool {
	if s == "" || strings.Contains(s, "__") {
		return false
	}
	for i, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
		case r == '-':
			if i == 0 || i == len(s)-1 {
				return false
			}
		default:
			return false
		}
	}
	return true
}

// NormalizeSlug lowercases the slug and turns spaces into hyphens.
func NormalizeSlug(slug string) string {
	slug = strings.ToLower(strings.TrimSpace(slug))
	slug = strings.ReplaceAll(slug, " ", "-")
	for strings.Contains(slug, "--") {
		slug = strings.ReplaceAll(slug, "--", "-")
	}
	return slug
}

// ValidateSlug checks the normalized shape of a connector slug.
func ValidateSlug(slug string) error {
	if !slugPattern(slug) {
		return ErrInvalid.Msgf("the slug must use lowercase letters, digits and single hyphens")
	}
	return nil
}

// SQLCatalog implements Catalog over the replicated connector entity.
type SQLCatalog struct {
	store *data.Store
}

var _ Catalog = (*SQLCatalog)(nil)

// NewCatalog returns a catalog backed by the store's operation log.
func NewCatalog(store *data.Store) *SQLCatalog {
	return &SQLCatalog{store: store}
}

// List returns the connectors that are not archived, ordered by name.
func (c *SQLCatalog) List(ctx context.Context) ([]Connector, error) {
	rows, err := c.store.Connectors().ListAll(ctx, data.Filter{})
	if err != nil {
		return nil, err
	}
	out := make([]Connector, 0, len(rows))
	for _, row := range rows {
		conn, err := fromData(row)
		if err != nil {
			return nil, err
		}
		out = append(out, conn)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Name == out[j].Name {
			return out[i].Slug < out[j].Slug
		}
		return out[i].Name < out[j].Name
	})
	return out, nil
}

// Get returns one connector by id.
func (c *SQLCatalog) Get(ctx context.Context, id string) (Connector, error) {
	row, err := c.store.Connectors().Get(ctx, id)
	if errors.Is(err, data.ErrNotFound) {
		return Connector{}, ErrNotFound
	}
	if err != nil {
		return Connector{}, err
	}
	return fromData(row)
}

// GetBySlug returns one connector by its slug.
func (c *SQLCatalog) GetBySlug(ctx context.Context, slug string) (Connector, error) {
	rows, err := c.store.Connectors().List(ctx, data.Filter{
		Fields: data.Fields{"slug": NormalizeSlug(slug)},
		Limit:  1,
	})
	if err != nil {
		return Connector{}, err
	}
	if len(rows) == 0 {
		return Connector{}, ErrNotFound
	}
	return fromData(rows[0])
}

// Save validates the connector and creates or updates it.
func (c *SQLCatalog) Save(ctx context.Context, in Connector) (Connector, error) {
	in, err := prepare(in)
	if err != nil {
		return Connector{}, err
	}
	if in.ID == "" {
		row, err := c.store.Connectors().Create(ctx, toData(in))
		if err != nil {
			return Connector{}, err
		}
		return fromData(row)
	}
	if _, err := c.store.Connectors().Get(ctx, in.ID); errors.Is(err, data.ErrNotFound) {
		return Connector{}, ErrNotFound
	} else if err != nil {
		return Connector{}, err
	}
	oauth, err := oauthFields(in.OAuth)
	if err != nil {
		return Connector{}, err
	}
	row, err := c.store.Connectors().Patch(ctx, in.ID, data.Fields{
		"slug":              in.Slug,
		"name":              in.Name,
		"icon":              in.Icon,
		"url":               in.URL,
		"scope":             string(in.Scope),
		"enabled":           boolInt(in.Enabled),
		"auth_kind":         string(in.Auth),
		"preset":            in.Preset,
		"owner_node":        in.OwnerNode,
		"oauth_config_json": oauth,
	})
	if err != nil {
		return Connector{}, err
	}
	return fromData(row)
}

// SetEnabled turns a connector on or off without archiving it.
func (c *SQLCatalog) SetEnabled(ctx context.Context, id string, enabled bool) error {
	_, err := c.store.Connectors().Patch(ctx, id, data.Fields{"enabled": boolInt(enabled)})
	return err
}

// Archive hides a connector from every node.
func (c *SQLCatalog) Archive(ctx context.Context, id string) error {
	return c.store.Connectors().Archive(ctx, id)
}

func prepare(c Connector) (Connector, error) {
	c.Slug = NormalizeSlug(c.Slug)
	if err := ValidateSlug(c.Slug); err != nil {
		return Connector{}, err
	}
	c.Name = strings.TrimSpace(c.Name)
	if c.Name == "" {
		return Connector{}, ErrInvalid.Msgf("the name is required")
	}
	c.URL = strings.TrimSpace(c.URL)
	parsed, err := url.Parse(c.URL)
	if c.URL != StdioURL && (err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "") {
		return Connector{}, ErrInvalid.Msgf("the url must be an absolute http or https URL")
	}
	if c.Scope == "" {
		c.Scope = ScopeBoth
	}
	if !c.Scope.Valid() {
		return Connector{}, ErrInvalid.Msgf("unknown scope %q", c.Scope)
	}
	if c.Auth == "" {
		c.Auth = AuthNone
	}
	if !c.Auth.Valid() {
		return Connector{}, ErrInvalid.Msgf("unknown auth kind %q", c.Auth)
	}
	if c.OAuth.Scopes == nil {
		c.OAuth.Scopes = []string{}
	}
	return c, nil
}

func toData(c Connector) data.Connector {
	oauth, _ := json.Marshal(c.OAuth)
	return data.Connector{
		ID:              c.ID,
		Slug:            c.Slug,
		Name:            c.Name,
		Icon:            c.Icon,
		URL:             c.URL,
		Scope:           string(c.Scope),
		Enabled:         boolInt(c.Enabled),
		AuthKind:        string(c.Auth),
		Preset:          c.Preset,
		OwnerNode:       c.OwnerNode,
		OAuthConfigJSON: oauth,
	}
}

func fromData(d data.Connector) (Connector, error) {
	var oauth OAuthConfig
	if len(d.OAuthConfigJSON) > 0 {
		if err := json.Unmarshal(d.OAuthConfigJSON, &oauth); err != nil {
			return Connector{}, fmt.Errorf("connector %s: oauth config: %w", d.ID, err)
		}
	}
	c := Connector{
		ID:        d.ID,
		Slug:      d.Slug,
		Name:      d.Name,
		Icon:      d.Icon,
		URL:       d.URL,
		Scope:     Scope(d.Scope),
		Enabled:   d.Enabled != 0,
		Auth:      AuthKind(d.AuthKind),
		Preset:    d.Preset,
		OwnerNode: d.OwnerNode,
		OAuth:     oauth,
	}
	var err error
	if c.CreatedAt, err = parseTime(d.CreatedAt); err != nil {
		return Connector{}, err
	}
	if c.UpdatedAt, err = parseTime(d.UpdatedAt); err != nil {
		return Connector{}, err
	}
	if d.ArchivedAt != nil {
		at, err := parseTime(*d.ArchivedAt)
		if err != nil {
			return Connector{}, err
		}
		c.ArchivedAt = &at
	}
	return c, nil
}

func oauthFields(o OAuthConfig) (map[string]any, error) {
	raw, err := json.Marshal(o)
	if err != nil {
		return nil, err
	}
	out := map[string]any{}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func parseTime(s string) (time.Time, error) {
	if s == "" {
		return time.Time{}, nil
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return time.Time{}, fmt.Errorf("connector timestamp %q: %w", s, err)
	}
	return t, nil
}

func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}
