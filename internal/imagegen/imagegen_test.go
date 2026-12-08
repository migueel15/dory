package imagegen

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// tinyPNG is a valid 1x1 transparent PNG.
var tinyPNG = []byte{
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
	0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
	0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
	0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
	0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
	0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
	0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
	0x42, 0x60, 0x82,
}

type fakeProvider struct {
	name string
	res  Result
	err  error
	got  Request
}

func (f *fakeProvider) Name() string { return f.name }
func (f *fakeProvider) Generate(_ context.Context, req Request) (Result, error) {
	f.got = req
	return f.res, f.err
}

func TestServiceDefaultAndOverride(t *testing.T) {
	fp := &fakeProvider{
		name: "custom",
		res:  Result{Data: tinyPNG, Model: "custom-v1"},
	}
	svc := NewService(func() Config {
		return Config{DefaultProvider: "custom"}
	})
	svc.Register("custom", func(Config) (Provider, error) { return fp, nil })

	res, err := svc.Generate(context.Background(), "", Request{Prompt: "a cat"})
	if err != nil {
		t.Fatalf("Generate failed: %v", err)
	}
	if res.Provider != "custom" || res.Model != "custom-v1" {
		t.Fatalf("unexpected result metadata: %+v", res)
	}
	if res.MIMEType != "image/png" || res.Extension != ".png" {
		t.Fatalf("unexpected mime/ext: %s %s", res.MIMEType, res.Extension)
	}
	if fp.got.Prompt != "a cat" {
		t.Fatalf("unexpected prompt: %q", fp.got.Prompt)
	}
}

func TestServiceUnknownProvider(t *testing.T) {
	svc := NewService(nil)
	if _, err := svc.Generate(context.Background(), "nope", Request{Prompt: "a dog"}); err == nil {
		t.Fatal("expected error for unknown provider")
	}
}

func TestCodexProvider(t *testing.T) {
	dir := t.TempDir()
	refPath := filepath.Join(dir, "ref.png")
	if err := os.WriteFile(refPath, tinyPNG, 0o600); err != nil {
		t.Fatal(err)
	}
	argsLog := filepath.Join(dir, "args.txt")
	scriptPath := filepath.Join(dir, "fake-codex")
	pngB64 := base64.StdEncoding.EncodeToString(tinyPNG)
	script := "#!/bin/sh\n" +
		"printf '%s\\n' \"$@\" > " + argsLog + "\n" +
		"workdir=\"\"\n" +
		"while [ $# -gt 0 ]; do\n" +
		"  if [ \"$1\" = \"-C\" ]; then shift; workdir=\"$1\"; fi\n" +
		"  shift\n" +
		"done\n" +
		"printf '%s' '" + pngB64 + "' | base64 -d > \"$workdir/output.png\"\n"
	if err := os.WriteFile(scriptPath, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}

	p := &CodexProvider{Binary: scriptPath, DefaultModel: "gpt-5"}
	res, err := p.Generate(context.Background(), Request{
		Prompt:         "pixel art mountain",
		AspectRatio:    "16:9",
		ReferenceImage: refPath,
	})
	if err != nil {
		t.Fatalf("CodexProvider.Generate failed: %v", err)
	}
	if res.Provider != ProviderCodex || res.Model != "gpt-5" || res.MIMEType != "image/png" {
		t.Fatalf("unexpected result: %+v", res)
	}
	rawArgs, err := os.ReadFile(argsLog)
	if err != nil {
		t.Fatal(err)
	}
	argsText := string(rawArgs)
	for _, want := range []string{"exec", "--ephemeral", "--skip-git-repo-check", "workspace-write", "image_generation", "--json", "-m", "gpt-5", "-i", refPath} {
		if !strings.Contains(argsText, want) {
			t.Errorf("expected codex args to contain %q, got:\n%s", want, argsText)
		}
	}
}

func TestGeminiProviderGenerateContent(t *testing.T) {
	var gotPath, gotKey string
	var gotBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotKey = r.Header.Get("x-goog-api-key")
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"candidates": []map[string]any{
				{
					"content": map[string]any{
						"parts": []map[string]any{
							{
								"inlineData": map[string]any{
									"mimeType": "image/png",
									"data":     base64.StdEncoding.EncodeToString(tinyPNG),
								},
							},
						},
					},
				},
			},
		})
	}))
	defer srv.Close()

	p := NewGeminiProvider("test-key", "gemini-2.5-flash-image")
	p.BaseURL = srv.URL
	res, err := p.Generate(context.Background(), Request{
		Prompt:      "a lighthouse at dusk",
		AspectRatio: "16:9",
	})
	if err != nil {
		t.Fatalf("GeminiProvider.Generate failed: %v", err)
	}
	if gotPath != "/v1beta/models/gemini-2.5-flash-image:generateContent" {
		t.Fatalf("unexpected path: %s", gotPath)
	}
	if gotKey != "test-key" {
		t.Fatalf("unexpected key: %s", gotKey)
	}
	if res.Provider != ProviderGemini || res.Model != "gemini-2.5-flash-image" || res.MIMEType != "image/png" {
		t.Fatalf("unexpected result: %+v", res)
	}
}

func TestGeminiProviderImagenPredict(t *testing.T) {
	var gotPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"predictions": []map[string]any{
				{
					"bytesBase64Encoded": base64.StdEncoding.EncodeToString(tinyPNG),
					"mimeType":           "image/png",
				},
			},
		})
	}))
	defer srv.Close()

	p := NewGeminiProvider("test-key", "imagen-3.0-generate-002")
	p.BaseURL = srv.URL
	res, err := p.Generate(context.Background(), Request{Prompt: "minimalist logo"})
	if err != nil {
		t.Fatalf("Imagen Generate failed: %v", err)
	}
	if gotPath != "/v1beta/models/imagen-3.0-generate-002:predict" {
		t.Fatalf("unexpected path: %s", gotPath)
	}
	if res.Model != "imagen-3.0-generate-002" || len(res.Data) != len(tinyPNG) {
		t.Fatalf("unexpected result: %+v", res)
	}
}
