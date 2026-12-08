package imagegen

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"

	"github.com/migueel15/dory/internal/apperr"
)

const (
	ProviderCodex  = "codex"
	ProviderGemini = "gemini"

	DefaultProvider    = ProviderCodex
	DefaultGeminiModel = "gemini-2.5-flash-image"
)

// Request describes an image generation or editing request.
type Request struct {
	Prompt         string
	AspectRatio    string
	Size           string
	ReferenceImage string
	Model          string
}

// Result holds the generated image bytes and metadata.
type Result struct {
	Data      []byte
	MIMEType  string
	Extension string
	Provider  string
	Model     string
}

// Provider generates an image from a Request.
type Provider interface {
	Name() string
	Generate(ctx context.Context, req Request) (Result, error)
}

// ImageProvider is an alias for Provider.
type ImageProvider = Provider

// Config holds the image generation settings for a node.
type Config struct {
	DefaultProvider string       `json:"default_provider"`
	Codex           CodexConfig  `json:"codex"`
	Gemini          GeminiConfig `json:"gemini"`
}

// CodexConfig configures the Codex CLI image generation provider.
type CodexConfig struct {
	Model string `json:"model"`
}

// GeminiConfig configures the Google Gemini / Imagen API provider.
type GeminiConfig struct {
	APIKey string `json:"api_key"`
	Model  string `json:"model"`
}

// ProviderFactory builds a Provider from the current node Config.
type ProviderFactory func(cfg Config) (Provider, error)

// Service resolves configured providers and runs image generation requests.
type Service struct {
	getConfig func() Config

	mu        sync.RWMutex
	factories map[string]ProviderFactory
}

// NewService creates a Service backed by getConfig with the built-in codex and
// gemini providers registered.
func NewService(getConfig func() Config) *Service {
	if getConfig == nil {
		getConfig = func() Config { return Config{DefaultProvider: DefaultProvider} }
	}
	s := &Service{
		getConfig: getConfig,
		factories: make(map[string]ProviderFactory),
	}
	s.Register(ProviderCodex, func(cfg Config) (Provider, error) {
		return NewCodexProvider(cfg.Codex.Model), nil
	})
	s.Register(ProviderGemini, func(cfg Config) (Provider, error) {
		return NewGeminiProvider(cfg.Gemini.APIKey, cfg.Gemini.Model), nil
	})
	return s
}

// Register adds or replaces a provider factory under name.
func (s *Service) Register(name string, factory ProviderFactory) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.factories[strings.ToLower(strings.TrimSpace(name))] = factory
}

// Providers returns the names of all registered providers.
func (s *Service) Providers() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]string, 0, len(s.factories))
	for name := range s.factories {
		out = append(out, name)
	}
	return out
}

// Generate runs req against providerName (or the configured default provider if empty).
func (s *Service) Generate(ctx context.Context, providerName string, req Request) (Result, error) {
	req.Prompt = strings.TrimSpace(req.Prompt)
	if req.Prompt == "" {
		return Result{}, apperr.New(apperr.Invalid, "prompt is required")
	}
	cfg := s.getConfig()
	name := strings.ToLower(strings.TrimSpace(providerName))
	if name == "" {
		name = strings.ToLower(strings.TrimSpace(cfg.DefaultProvider))
	}
	if name == "" {
		name = DefaultProvider
	}

	s.mu.RLock()
	factory, ok := s.factories[name]
	s.mu.RUnlock()
	if !ok {
		return Result{}, apperr.Newf(apperr.Invalid, "unknown image provider %q", name)
	}

	provider, err := factory(cfg)
	if err != nil {
		return Result{}, err
	}
	res, err := provider.Generate(ctx, req)
	if err != nil {
		return Result{}, err
	}
	if len(res.Data) == 0 {
		return Result{}, fmt.Errorf("image provider %q returned empty image data", name)
	}
	if res.Provider == "" {
		res.Provider = provider.Name()
	}
	if res.MIMEType == "" {
		res.MIMEType = http.DetectContentType(res.Data)
	}
	if res.Extension == "" {
		res.Extension = extensionForMIME(res.MIMEType)
	}
	return res, nil
}

func extensionForMIME(mimeType string) string {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "image/jpeg", "image/jpg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "image/avif":
		return ".avif"
	case "image/svg+xml":
		return ".svg"
	default:
		return ".png"
	}
}
