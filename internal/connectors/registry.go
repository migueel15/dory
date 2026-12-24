package connectors

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultRegistryURL is the base URL of the official MCP registry.
	DefaultRegistryURL = "https://registry.modelcontextprotocol.io"
	defaultRegistryTTL = 5 * time.Minute
	defaultCatalogLim  = 24
	maxCatalogLim      = 50
)

// CatalogEntry is a unified connector catalog item, whether it comes from
// the official MCP registry or from Dory's built-in definitions (such as
// Google BYO OAuth presets that the registry schema cannot express).
type CatalogEntry struct {
	ID            string           `json:"id"`
	Name          string           `json:"name"`
	Slug          string           `json:"slug"`
	Description   string           `json:"description,omitempty"`
	Icon          string           `json:"icon,omitempty"`
	Version       string           `json:"version,omitempty"`
	WebsiteURL    string           `json:"website_url,omitempty"`
	RepositoryURL string           `json:"repository_url,omitempty"`
	Source        string           `json:"source"`
	Verified      bool             `json:"verified,omitempty"`
	Remotes       []CatalogRemote  `json:"remotes,omitempty"`
	Packages      []CatalogPackage `json:"packages,omitempty"`
}

// CatalogRemote is a streamable-http endpoint offered by a catalog entry.
type CatalogRemote struct {
	URL   string      `json:"url"`
	Auth  AuthKind    `json:"auth"`
	Scope Scope       `json:"scope,omitempty"`
	OAuth OAuthConfig `json:"oauth,omitempty"`
}

// CatalogPackage is a local stdio package (ADR-064) offered by a catalog entry.
type CatalogPackage struct {
	RegistryType string          `json:"registry_type"`
	Identifier   string          `json:"identifier"`
	Version      string          `json:"version,omitempty"`
	RuntimeHint  string          `json:"runtime_hint,omitempty"`
	Command      string          `json:"command"`
	Args         []string        `json:"args,omitempty"`
	EnvVars      []CatalogEnvVar `json:"env_vars,omitempty"`
}

// CatalogEnvVar describes an environment variable expected by a stdio package.
type CatalogEnvVar struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	IsRequired  bool   `json:"is_required,omitempty"`
	IsSecret    bool   `json:"is_secret,omitempty"`
}

// CatalogQuery filters the unified connector catalog.
type CatalogQuery struct {
	Query        string
	Transport    string // "", "all", "http", "stdio"
	Auth         string // "", "all", "oauth", "byo_oauth", "bearer", "none"
	VerifiedOnly bool
	Cursor       string
	Limit        int
}

// CatalogResponse is returned by GET /api/connectors/catalog.
type CatalogResponse struct {
	Items               []CatalogEntry `json:"items"`
	NextCursor          string         `json:"next_cursor,omitempty"`
	RedirectURI         string         `json:"redirect_uri,omitempty"`
	RegistryUnavailable bool           `json:"registry_unavailable,omitempty"`
}

// RegistryClient fetches and caches MCP server definitions from the official
// MCP registry and merges them with Dory's built-in definitions.
type RegistryClient struct {
	BaseURL string
	HTTP    *http.Client
	TTL     time.Duration

	mu    sync.Mutex
	cache map[string]cachedRegistryPage
}

type cachedRegistryPage struct {
	expires time.Time
	items   []CatalogEntry
	next    string
}

// NewRegistryClient creates a client for the official MCP registry.
func NewRegistryClient() *RegistryClient {
	return &RegistryClient{
		BaseURL: DefaultRegistryURL,
		HTTP:    &http.Client{Timeout: 6 * time.Second},
		TTL:     defaultRegistryTTL,
		cache:   make(map[string]cachedRegistryPage),
	}
}

// Search queries the unified catalog, merging built-in entries on the first
// page with live results from the official MCP registry.
func (c *RegistryClient) Search(ctx context.Context, q CatalogQuery) CatalogResponse {
	limit := q.Limit
	if limit <= 0 {
		limit = defaultCatalogLim
	}
	if limit > maxCatalogLim {
		limit = maxCatalogLim
	}
	transport := strings.ToLower(strings.TrimSpace(q.Transport))
	auth := strings.ToLower(strings.TrimSpace(q.Auth))
	query := strings.TrimSpace(q.Query)

	items := make([]CatalogEntry, 0, limit)
	seenURLs := make(map[string]struct{})
	seenSlugs := make(map[string]struct{})

	// Include built-in entries (e.g. Google BYO OAuth and verified OAuth presets)
	// on the first page so they are always searchable in the same unified list.
	if q.Cursor == "" {
		for _, p := range Presets() {
			if p.Slug == "custom" {
				continue
			}
			entry := presetToCatalogEntry(p)
			if !matchesCatalogFilter(entry, query, transport, auth) {
				continue
			}
			items = append(items, entry)
			seenSlugs[entry.Slug] = struct{}{}
			for _, r := range entry.Remotes {
				seenURLs[normalizeURL(r.URL)] = struct{}{}
			}
		}
	}

	// BYO OAuth is only represented by built-in entries; no need to hit the registry.
	if auth == string(AuthBYOOAuth) {
		return CatalogResponse{Items: items}
	}

	regItems, nextCursor, err := c.fetchRegistry(ctx, query, q.Cursor, limit)
	if err != nil {
		return CatalogResponse{
			Items:               items,
			RegistryUnavailable: true,
		}
	}

	for _, entry := range regItems {
		if q.VerifiedOnly && !entry.Verified {
			continue
		}
		if !matchesCatalogFilter(entry, "", transport, auth) {
			continue
		}
		if isDuplicate(entry, seenURLs, seenSlugs) {
			continue
		}
		items = append(items, entry)
		seenSlugs[entry.Slug] = struct{}{}
		for _, r := range entry.Remotes {
			seenURLs[normalizeURL(r.URL)] = struct{}{}
		}
	}

	return CatalogResponse{
		Items:      items,
		NextCursor: nextCursor,
	}
}

func (c *RegistryClient) fetchRegistry(ctx context.Context, query, cursor string, limit int) ([]CatalogEntry, string, error) {
	base := strings.TrimRight(c.BaseURL, "/")
	if base == "" {
		base = DefaultRegistryURL
	}
	params := url.Values{}
	params.Set("version", "latest")
	params.Set("limit", strconv.Itoa(limit))
	if query != "" {
		params.Set("search", query)
	}
	if cursor != "" {
		params.Set("cursor", cursor)
	}
	endpoint := base + "/v0.1/servers?" + params.Encode()

	ttl := c.TTL
	if ttl <= 0 {
		ttl = defaultRegistryTTL
	}
	now := time.Now()
	c.mu.Lock()
	if c.cache != nil {
		if hit, ok := c.cache[endpoint]; ok && now.Before(hit.expires) {
			c.mu.Unlock()
			return hit.items, hit.next, nil
		}
	}
	c.mu.Unlock()

	client := c.HTTP
	if client == nil {
		client = &http.Client{Timeout: 6 * time.Second}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("registry status %d", resp.StatusCode)
	}

	var payload registryListResponse
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, "", err
	}

	out := make([]CatalogEntry, 0, len(payload.Servers))
	for _, item := range payload.Servers {
		if entry, ok := normalizeRegistryItem(item); ok {
			out = append(out, entry)
		}
	}

	c.mu.Lock()
	if c.cache == nil {
		c.cache = make(map[string]cachedRegistryPage)
	}
	// Keep cache bounded.
	if len(c.cache) > 128 {
		for k, v := range c.cache {
			if now.After(v.expires) {
				delete(c.cache, k)
			}
		}
		if len(c.cache) > 128 {
			c.cache = make(map[string]cachedRegistryPage)
		}
	}
	c.cache[endpoint] = cachedRegistryPage{
		expires: now.Add(ttl),
		items:   out,
		next:    payload.Metadata.NextCursor,
	}
	c.mu.Unlock()

	return out, payload.Metadata.NextCursor, nil
}

// Raw official MCP registry response shapes (v0.1 / server.schema.json 2025-12-11).
type registryListResponse struct {
	Servers  []registryServerItem `json:"servers"`
	Metadata struct {
		NextCursor string `json:"nextCursor"`
		Count      int    `json:"count"`
	} `json:"metadata"`
}

type registryServerItem struct {
	Server registryServer `json:"server"`
	Meta   struct {
		Official *struct {
			Status   string `json:"status"`
			IsLatest bool   `json:"isLatest"`
		} `json:"io.modelcontextprotocol.registry/official"`
	} `json:"_meta"`
}

type registryServer struct {
	Name        string `json:"name"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Version     string `json:"version"`
	WebsiteURL  string `json:"websiteUrl"`
	Repository  *struct {
		URL string `json:"url"`
	} `json:"repository"`
	Icons []struct {
		Src string `json:"src"`
	} `json:"icons"`
	Remotes  []registryRemote  `json:"remotes"`
	Packages []registryPackage `json:"packages"`
}

type registryRemote struct {
	Type    string `json:"type"`
	URL     string `json:"url"`
	Headers []struct {
		Name       string `json:"name"`
		Value      string `json:"value"`
		IsRequired bool   `json:"isRequired"`
		IsSecret   bool   `json:"isSecret"`
	} `json:"headers"`
}

type registryPackage struct {
	RegistryType string `json:"registryType"`
	Identifier   string `json:"identifier"`
	Version      string `json:"version"`
	RuntimeHint  string `json:"runtimeHint"`
	Transport    struct {
		Type string `json:"type"`
	} `json:"transport"`
	EnvironmentVariables []struct {
		Name        string `json:"name"`
		Description string `json:"description"`
		IsRequired  bool   `json:"isRequired"`
		IsSecret    bool   `json:"isSecret"`
	} `json:"environmentVariables"`
}

func normalizeRegistryItem(item registryServerItem) (CatalogEntry, bool) {
	if item.Meta.Official != nil {
		if item.Meta.Official.Status != "" && item.Meta.Official.Status != "active" {
			return CatalogEntry{}, false
		}
		if !item.Meta.Official.IsLatest {
			return CatalogEntry{}, false
		}
	}
	srv := item.Server
	if strings.TrimSpace(srv.Name) == "" {
		return CatalogEntry{}, false
	}

	remotes := make([]CatalogRemote, 0, len(srv.Remotes))
	for _, r := range srv.Remotes {
		if r.Type != "streamable-http" {
			continue
		}
		u, err := url.Parse(strings.TrimSpace(r.URL))
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
			continue
		}
		auth := AuthOAuth
		for _, h := range r.Headers {
			if strings.EqualFold(h.Name, "Authorization") && strings.Contains(strings.ToLower(h.Value), "bearer") {
				auth = AuthBearer
				break
			}
		}
		remotes = append(remotes, CatalogRemote{
			URL:   u.String(),
			Auth:  auth,
			Scope: ScopeBoth,
		})
	}

	packages := make([]CatalogPackage, 0, len(srv.Packages))
	for _, p := range srv.Packages {
		if p.Transport.Type != "stdio" || strings.TrimSpace(p.Identifier) == "" {
			continue
		}
		cmd, args, ok := resolvePackageCommand(p.RegistryType, p.RuntimeHint, p.Identifier)
		if !ok {
			continue
		}
		envVars := make([]CatalogEnvVar, 0, len(p.EnvironmentVariables))
		for _, ev := range p.EnvironmentVariables {
			if strings.TrimSpace(ev.Name) == "" {
				continue
			}
			envVars = append(envVars, CatalogEnvVar{
				Name:        ev.Name,
				Description: ev.Description,
				IsRequired:  ev.IsRequired,
				IsSecret:    ev.IsSecret,
			})
		}
		packages = append(packages, CatalogPackage{
			RegistryType: p.RegistryType,
			Identifier:   p.Identifier,
			Version:      p.Version,
			RuntimeHint:  p.RuntimeHint,
			Command:      cmd,
			Args:         args,
			EnvVars:      envVars,
		})
	}

	if len(remotes) == 0 && len(packages) == 0 {
		return CatalogEntry{}, false
	}

	name := strings.TrimSpace(srv.Title)
	if name == "" {
		name = srv.Name
	}
	var icon string
	for _, ic := range srv.Icons {
		if validCatalogIcon(ic.Src) {
			icon = ic.Src
			break
		}
	}
	var repoURL string
	if srv.Repository != nil {
		repoURL = strings.TrimSpace(srv.Repository.URL)
	}

	return CatalogEntry{
		ID:            srv.Name,
		Name:          name,
		Slug:          catalogSlug(srv.Name),
		Description:   strings.TrimSpace(srv.Description),
		Icon:          icon,
		Version:       srv.Version,
		WebsiteURL:    strings.TrimSpace(srv.WebsiteURL),
		RepositoryURL: repoURL,
		Source:        "registry",
		Verified:      isDomainVerified(srv.Name, remotes),
		Remotes:       remotes,
		Packages:      packages,
	}, true
}

func resolvePackageCommand(registryType, runtimeHint, identifier string) (string, []string, bool) {
	switch strings.ToLower(strings.TrimSpace(registryType)) {
	case "npm":
		cmd := "npx"
		if runtimeHint == "npx" || runtimeHint == "bunx" || runtimeHint == "pnpx" {
			cmd = runtimeHint
		}
		return cmd, []string{"-y", identifier}, true
	case "pypi":
		cmd := "uvx"
		if runtimeHint == "uvx" || runtimeHint == "pipx" {
			cmd = runtimeHint
		}
		return cmd, []string{identifier}, true
	case "oci":
		return "docker", []string{"run", "-i", "--rm", identifier}, true
	default:
		return "", nil, false
	}
}

func presetToCatalogEntry(p Preset) CatalogEntry {
	return CatalogEntry{
		ID:          p.Slug,
		Name:        p.Name,
		Slug:        p.Slug,
		Description: p.Description,
		Icon:        p.Icon,
		Source:      "builtin",
		Verified:    true,
		Remotes: []CatalogRemote{
			{
				URL:   p.URL,
				Auth:  p.Auth,
				Scope: p.Scope,
				OAuth: p.OAuth,
			},
		},
	}
}

func matchesCatalogFilter(entry CatalogEntry, query, transport, auth string) bool {
	if query != "" {
		q := strings.ToLower(query)
		if !strings.Contains(strings.ToLower(entry.Name), q) &&
			!strings.Contains(strings.ToLower(entry.ID), q) &&
			!strings.Contains(strings.ToLower(entry.Description), q) {
			return false
		}
	}
	switch transport {
	case "http":
		if len(entry.Remotes) == 0 {
			return false
		}
	case "stdio":
		if len(entry.Packages) == 0 {
			return false
		}
	}
	if auth != "" && auth != "all" {
		matched := false
		for _, r := range entry.Remotes {
			if string(r.Auth) == auth {
				matched = true
				break
			}
		}
		if !matched && auth == string(AuthNone) && len(entry.Packages) > 0 {
			matched = true
		}
		if !matched {
			return false
		}
	}
	return true
}

func isDuplicate(entry CatalogEntry, seenURLs, seenSlugs map[string]struct{}) bool {
	for _, r := range entry.Remotes {
		if _, ok := seenURLs[normalizeURL(r.URL)]; ok {
			return true
		}
	}
	if entry.Slug != "" {
		if _, ok := seenSlugs[entry.Slug]; ok && len(entry.Remotes) > 0 {
			return true
		}
	}
	return false
}

func normalizeURL(raw string) string {
	return strings.TrimRight(strings.ToLower(strings.TrimSpace(raw)), "/")
}

func validCatalogIcon(raw string) bool {
	if !strings.HasPrefix(raw, "https://") || len(raw) > 2048 {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	return !IsLoopback(raw)
}

var nonSlugRe = regexp.MustCompile(`[^a-z0-9]+`)

func catalogSlug(name string) string {
	// Prefer the part after "/" in reverse-DNS names (e.g. "app.linear/linear" -> "linear").
	s := name
	if idx := strings.LastIndex(s, "/"); idx >= 0 && idx+1 < len(s) {
		s = s[idx+1:]
	}
	s = strings.ToLower(s)
	s = nonSlugRe.ReplaceAllString(s, "-")
	s = strings.Trim(s, "-")
	if len(s) > 40 {
		s = strings.TrimRight(s[:40], "-")
	}
	if s == "" {
		return "mcp-server"
	}
	return s
}

// isDomainVerified reports whether a registry server uses DNS/domain
// verification (not a personal io.github.* namespace) and serves a remote
// endpoint under that same verified domain (e.g. app.linear/linear -> mcp.linear.app).
func isDomainVerified(serverName string, remotes []CatalogRemote) bool {
	if len(remotes) == 0 {
		return false
	}
	ns, _, ok := strings.Cut(strings.ToLower(strings.TrimSpace(serverName)), "/")
	if !ok || ns == "" || strings.HasPrefix(ns, "io.github.") {
		return false
	}
	parts := strings.Split(ns, ".")
	if len(parts) < 2 {
		return false
	}
	// Reverse the namespace to obtain the domain (e.g. "app.linear" -> "linear.app",
	// "com.figma.mcp" -> "mcp.figma.com" -> root "figma.com").
	for i, j := 0, len(parts)-1; i < j; i, j = i+1, j-1 {
		parts[i], parts[j] = parts[j], parts[i]
	}
	rootDomain := parts[len(parts)-2] + "." + parts[len(parts)-1]
	for _, r := range remotes {
		u, err := url.Parse(r.URL)
		if err != nil {
			continue
		}
		host := strings.ToLower(u.Hostname())
		if host == rootDomain || strings.HasSuffix(host, "."+rootDomain) {
			return true
		}
	}
	return false
}
