package connectors

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestRegistryClientSearchAndNormalize(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.URL.Path != "/v0.1/servers" {
			http.NotFound(w, r)
			return
		}
		resp := map[string]any{
			"servers": []map[string]any{
				// Duplicate of built-in Linear (same URL) -> should be deduplicated
				{
					"server": map[string]any{
						"name":    "app.linear/linear",
						"title":   "Linear",
						"version": "1.0.0",
						"remotes": []map[string]any{
							{"type": "streamable-http", "url": "https://mcp.linear.app/mcp"},
						},
					},
					"_meta": map[string]any{
						"io.modelcontextprotocol.registry/official": map[string]any{"status": "active", "isLatest": true},
					},
				},
				// Streamable-HTTP with Bearer header
				{
					"server": map[string]any{
						"name":        "io.example/acme-api",
						"title":       "Acme API",
						"description": "Remote Acme API server",
						"version":     "2.0.0",
						"websiteUrl":  "https://acme.example.com",
						"icons":       []map[string]any{{"src": "https://acme.example.com/logo.png"}},
						"remotes": []map[string]any{
							{
								"type": "streamable-http",
								"url":  "https://mcp.acme.example.com/mcp",
								"headers": []map[string]any{
									{"name": "Authorization", "value": "Bearer {api_key}", "isRequired": true, "isSecret": true},
								},
							},
							{"type": "sse", "url": "https://mcp.acme.example.com/sse"},
						},
					},
					"_meta": map[string]any{
						"io.modelcontextprotocol.registry/official": map[string]any{"status": "active", "isLatest": true},
					},
				},
				// Stdio npm package with env var
				{
					"server": map[string]any{
						"name":        "com.example/local-files",
						"title":       "Local Files",
						"description": "Local stdio server",
						"version":     "0.5.0",
						"packages": []map[string]any{
							{
								"registryType": "npm",
								"identifier":   "@example/mcp-files",
								"runtimeHint":  "npx",
								"transport":    map[string]any{"type": "stdio"},
								"environmentVariables": []map[string]any{
									{"name": "FILES_TOKEN", "description": "API token", "isRequired": true, "isSecret": true},
								},
							},
						},
					},
					"_meta": map[string]any{
						"io.modelcontextprotocol.registry/official": map[string]any{"status": "active", "isLatest": true},
					},
				},
				// SSE-only -> should be filtered out
				{
					"server": map[string]any{
						"name":    "io.example/sse-only",
						"title":   "SSE Only",
						"version": "1.0.0",
						"remotes": []map[string]any{{"type": "sse", "url": "https://sse.example.com/mcp"}},
					},
					"_meta": map[string]any{
						"io.modelcontextprotocol.registry/official": map[string]any{"status": "active", "isLatest": true},
					},
				},
				// Deprecated -> should be filtered out
				{
					"server": map[string]any{
						"name":    "io.example/old",
						"title":   "Old",
						"version": "0.1.0",
						"remotes": []map[string]any{{"type": "streamable-http", "url": "https://old.example.com/mcp"}},
					},
					"_meta": map[string]any{
						"io.modelcontextprotocol.registry/official": map[string]any{"status": "deprecated", "isLatest": true},
					},
				},
			},
			"metadata": map[string]any{
				"nextCursor": "next-page-token",
				"count":      5,
			},
		}
		_ = json.NewEncoder(w).Encode(resp)
	}))
	defer srv.Close()

	client := &RegistryClient{
		BaseURL: srv.URL,
		HTTP:    srv.Client(),
		TTL:     time.Minute,
	}

	got := client.Search(context.Background(), CatalogQuery{Limit: 20})
	if got.RegistryUnavailable {
		t.Fatalf("expected registry available")
	}
	if got.NextCursor != "next-page-token" {
		t.Fatalf("NextCursor = %q, want next-page-token", got.NextCursor)
	}

	var foundLinear, foundAcme, foundLocal int
	for _, it := range got.Items {
		switch it.Slug {
		case "linear":
			foundLinear++
		case "acme-api":
			foundAcme++
			if len(it.Remotes) != 1 || it.Remotes[0].Auth != AuthBearer {
				t.Fatalf("expected acme-api remote with bearer auth, got %+v", it.Remotes)
			}
			if it.Icon != "https://acme.example.com/logo.png" {
				t.Fatalf("expected icon preserved, got %q", it.Icon)
			}
		case "local-files":
			foundLocal++
			if len(it.Packages) != 1 || it.Packages[0].Command != "npx" || len(it.Packages[0].EnvVars) != 1 {
				t.Fatalf("unexpected stdio package: %+v", it.Packages)
			}
		case "sse-only", "old":
			t.Fatalf("unexpected filtered item %q", it.Slug)
		}
	}
	if foundLinear != 1 {
		t.Fatalf("expected linear deduplicated to 1 entry, got %d", foundLinear)
	}
	if foundAcme != 1 || foundLocal != 1 {
		t.Fatalf("expected acme-api (1) and local-files (1), got %d and %d", foundAcme, foundLocal)
	}

	// Second identical call should hit cache.
	_ = client.Search(context.Background(), CatalogQuery{Limit: 20})
	if hits.Load() != 1 {
		t.Fatalf("expected 1 HTTP hit due to cache, got %d", hits.Load())
	}

	// BYO OAuth filter should return Google presets without hitting registry again.
	byo := client.Search(context.Background(), CatalogQuery{Auth: string(AuthBYOOAuth)})
	if len(byo.Items) == 0 {
		t.Fatalf("expected BYO OAuth built-in items")
	}
	for _, it := range byo.Items {
		if len(it.Remotes) == 0 || it.Remotes[0].Auth != AuthBYOOAuth {
			t.Fatalf("expected only byo_oauth items, got %+v", it)
		}
	}
	if hits.Load() != 1 {
		t.Fatalf("expected BYO OAuth filter not to call registry, hits=%d", hits.Load())
	}

	// Stdio filter should return only stdio packages.
	stdioOnly := client.Search(context.Background(), CatalogQuery{Transport: "stdio", Limit: 20})
	if len(stdioOnly.Items) != 1 || stdioOnly.Items[0].Slug != "local-files" {
		t.Fatalf("expected only local-files for stdio filter, got %+v", stdioOnly.Items)
	}
}

func TestRegistryClientOfflineFallback(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "down", http.StatusBadGateway)
	}))
	defer srv.Close()

	client := &RegistryClient{BaseURL: srv.URL, HTTP: srv.Client(), TTL: time.Minute}
	got := client.Search(context.Background(), CatalogQuery{Query: "google"})
	if !got.RegistryUnavailable {
		t.Fatalf("expected RegistryUnavailable=true on 502")
	}
	if len(got.Items) == 0 {
		t.Fatalf("expected built-in google items even when registry is down")
	}
}

func TestIsDomainVerified(t *testing.T) {
	cases := []struct {
		name    string
		url     string
		want    bool
	}{
		{"app.linear/linear", "https://mcp.linear.app/mcp", true},
		{"com.figma.mcp/mcp", "https://mcp.figma.com/mcp", true},
		{"io.github.someone/linear-mcp", "https://mcp.linear.app/mcp", false},
		{"ai.smithery/smithery-notion", "https://mcp.notion.com/mcp", false},
	}
	for _, tc := range cases {
		got := isDomainVerified(tc.name, []CatalogRemote{{URL: tc.url}})
		if got != tc.want {
			t.Errorf("isDomainVerified(%q, %q) = %v, want %v", tc.name, tc.url, got, tc.want)
		}
	}
}
