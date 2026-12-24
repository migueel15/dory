package connectors

import (
	"testing"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestExtractUIMeta(t *testing.T) {
	uri, title, vis := extractUIMeta(sdk.Meta{
		"ui": map[string]any{
			"resourceUri": "ui://dashboard/main",
			"title":       "Panel principal",
			"visibility":  []any{"model", "app"},
		},
	})
	if uri != "ui://dashboard/main" {
		t.Fatalf("got uri %q, want ui://dashboard/main", uri)
	}
	if title != "Panel principal" {
		t.Fatalf("got title %q, want Panel principal", title)
	}
	if len(vis) != 2 || vis[0] != "model" || vis[1] != "app" {
		t.Fatalf("got visibility %v, want [model app]", vis)
	}

	// Non-ui:// URIs must be ignored.
	badURI, _, _ := extractUIMeta(sdk.Meta{
		"ui": map[string]any{"resourceUri": "https://evil.example/app.html"},
	})
	if badURI != "" {
		t.Fatalf("expected empty uri for non-ui scheme, got %q", badURI)
	}
}

func TestExtractUIResource(t *testing.T) {
	res, err := extractUIResource("ui://app/view", &sdk.ReadResourceResult{
		Contents: []*sdk.ResourceContents{
			{
				URI:      "ui://app/view",
				MIMEType: "text/html;profile=mcp-app",
				Text:     "<!doctype html><h1>Hola</h1>",
			},
		},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if res.HTML != "<!doctype html><h1>Hola</h1>" || res.MIMEType != "text/html;profile=mcp-app" {
		t.Fatalf("unexpected resource: %+v", res)
	}

	// Non-HTML MIME must be rejected.
	_, err = extractUIResource("ui://app/bin", &sdk.ReadResourceResult{
		Contents: []*sdk.ResourceContents{
			{URI: "ui://app/bin", MIMEType: "application/octet-stream", Text: "abc"},
		},
	})
	if err == nil {
		t.Fatal("expected error for non-html mime type")
	}
}
