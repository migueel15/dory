package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/migueel15/dory/internal/connectors"
	"github.com/pelletier/go-toml/v2"
)

type discoveredMCP struct {
	Source string `json:"source"`
	Name   string `json:"name"`
	Slug   string `json:"slug"`
	URL    string `json:"url,omitempty"`
	Icon   string `json:"icon,omitempty"`
	Reason string `json:"reason,omitempty"`
	Bearer bool   `json:"bearer"`
	token  string
}

var slugChars = regexp.MustCompile("[^a-z0-9]+")

func discoverMCP(home string) ([]discoveredMCP, []string) {
	out := []discoveredMCP{}
	warnings := []string{}
	for _, src := range []struct{ name, path, key string }{
		{"Antigravity", ".gemini/config/mcp_config.json", "mcpServers"},
		{"Antigravity IDE", ".gemini/antigravity/mcp_config.json", "mcpServers"},
		{"Antigravity CLI", ".gemini/antigravity-cli/mcp_config.json", "mcpServers"},
		{"Claude Code", ".claude.json", "mcpServers"},
		{"OpenCode", ".config/opencode/opencode.json", "mcp"},
		{"Codex", ".codex/config.toml", "mcp_servers"},
	} {
		path := filepath.Join(home, src.path)
		info, err := os.Lstat(path)
		if os.IsNotExist(err) || err == nil && info.Size() == 0 {
			continue
		}
		if err != nil || !info.Mode().IsRegular() || info.Size() > 4<<20 {
			warnings = append(warnings, src.name)
			continue
		}
		f, err := os.Open(path)
		if err != nil {
			warnings = append(warnings, src.name)
			continue
		}
		raw, err := io.ReadAll(io.LimitReader(f, 4<<20))
		f.Close()
		var root map[string]any
		if err == nil {
			if src.key == "mcp_servers" {
				err = toml.Unmarshal(raw, &root)
			} else {
				err = json.Unmarshal(raw, &root)
			}
		}
		servers, ok := root[src.key].(map[string]any)
		if err != nil || !ok && root[src.key] != nil {
			warnings = append(warnings, src.name)
			continue
		}
		for name, v := range servers {
			if strings.EqualFold(name, "dory") {
				continue
			}
			obj, _ := v.(map[string]any)
			out = append(out, inspectMCP(src.name, name, obj))
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Source == out[j].Source {
			return out[i].Name < out[j].Name
		}
		return out[i].Source < out[j].Source
	})
	return out, warnings
}

func inspectMCP(source, name string, obj map[string]any) discoveredMCP {
	d := discoveredMCP{Source: source, Name: name, Slug: strings.Trim(slugChars.ReplaceAllString(strings.ToLower(name), "-"), "-")}
	icon, _ := obj["icon"].(string)
	d.Icon = connectors.IconSource(icon)
	icons, _ := obj["icons"].([]any)
	for _, v := range icons {
		if d.Icon != "" {
			break
		}
		entry, _ := v.(map[string]any)
		src, _ := entry["src"].(string)
		d.Icon = connectors.IconSource(src)
	}
	if obj["command"] != nil || obj["type"] == "local" {
		d.Reason = "stdio"
		return d
	}
	raw, _ := obj["serverUrl"].(string)
	if raw == "" {
		raw, _ = obj["url"].(string)
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.ContainsAny(raw, "$ {}") || (u.Scheme != "https" && u.Scheme != "http") || d.Slug == "" || obj["type"] == "sse" {
		d.Reason = "Configuración manual"
		return d
	}
	for _, k := range []string{"env", "env_http_headers", "bearer_token_env_var", "auth", "oauth", "bearerToken", "oauthConfig"} {
		if obj[k] != nil {
			d.Reason = "Autenticación manual"
			return d
		}
	}
	for _, key := range []string{"headers", "http_headers"} {
		if obj[key] == nil {
			continue
		}
		headers, ok := obj[key].(map[string]any)
		if !ok {
			d.Reason = "Cabeceras no compatibles"
			return d
		}
		for k, v := range headers {
			h, _ := v.(string)
			token, ok := strings.CutPrefix(h, "Bearer ")
			if !ok || token == "" || d.Bearer || !strings.EqualFold(k, "authorization") || strings.ContainsAny(token, "$ {}\r\n") || (u.Scheme != "https" && !connectors.IsLoopback(raw)) {
				d.Reason = "Cabeceras no compatibles"
				return d
			}
			d.Bearer = true
			d.token = token
		}
	}
	d.URL = raw
	return d
}

func (s *Server) discovery(w http.ResponseWriter, r *http.Request) {
	home, err := os.UserHomeDir()
	if err != nil {
		s.connectorsUnavailable(w, r)
		return
	}
	rows, warnings := discoverMCP(home)
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == http.MethodGet {
		writeJSON(w, 200, map[string]any{"items": rows, "warnings": warnings})
		return
	}
	var in struct {
		Source, Name, URL string
		OAuth, Bearer     bool
	}
	if !decode(w, r, &in) {
		return
	}
	if s.ConnectorCatalog == nil {
		s.connectorsUnavailable(w, r)
		return
	}
	for _, d := range rows {
		if d.Source != in.Source || d.Name != in.Name || d.URL != in.URL || d.Reason != "" || d.Bearer != in.Bearer {
			continue
		}
		ctx := r.Context()
		list, err := s.ConnectorCatalog.List(ctx)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		for _, c := range list {
			if c.Slug == d.Slug || c.URL == d.URL && (!connectors.IsLoopback(d.URL) || c.OwnerNode == s.Node.ID) {
				writeErr(w, r, connectors.ErrInvalid.Msgf("connector already exists"))
				return
			}
		}
		auth := connectors.AuthNone
		if d.Bearer {
			if s.ConnectorVault == nil {
				s.connectorsUnavailable(w, r)
				return
			}
			auth = connectors.AuthBearer
		} else if in.OAuth {
			auth = connectors.AuthOAuth
		}
		c, err := s.ConnectorCatalog.Save(ctx, connectors.Connector{Name: d.Name, Slug: d.Slug, URL: d.URL, OwnerNode: s.Node.ID, Auth: auth, Scope: connectors.ScopeBoth, Preset: "discovery:" + d.Source, Icon: d.Icon})
		if err != nil {
			writeErr(w, r, err)
			return
		}
		if d.Bearer {
			if err = s.ConnectorVault.Put(ctx, c.ID, connectors.Credential{BearerToken: d.token}); err != nil {
				if rollback := s.ConnectorCatalog.Archive(ctx, c.ID); rollback != nil {
					s.connectorChanged(c.ID)
				}
				writeErr(w, r, err)
				return
			}
		}
		s.connectorChanged(c.ID)
		writeJSON(w, 201, c)
		return
	}
	writeErr(w, r, connectors.ErrInvalid.Msgf("configuration changed or unsupported"))
}
