package imagegen

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/apperr"
)

const defaultGeminiBaseURL = "https://generativelanguage.googleapis.com"

// GeminiProvider generates images using the official Google Gemini / Imagen API.
type GeminiProvider struct {
	APIKey       string
	DefaultModel string
	BaseURL      string
	Client       *http.Client
}

// NewGeminiProvider returns a GeminiProvider configured with apiKey and defaultModel.
func NewGeminiProvider(apiKey, defaultModel string) *GeminiProvider {
	return &GeminiProvider{
		APIKey:       strings.TrimSpace(apiKey),
		DefaultModel: strings.TrimSpace(defaultModel),
		BaseURL:      defaultGeminiBaseURL,
		Client:       &http.Client{Timeout: 120 * time.Second},
	}
}

func (p *GeminiProvider) Name() string {
	return ProviderGemini
}

func (p *GeminiProvider) Generate(ctx context.Context, req Request) (Result, error) {
	apiKey := strings.TrimSpace(p.APIKey)
	if apiKey == "" {
		apiKey = strings.TrimSpace(os.Getenv("GEMINI_API_KEY"))
	}
	if apiKey == "" {
		return Result{}, apperr.New(apperr.Invalid, "Gemini API key is not configured (set it in Settings or GEMINI_API_KEY)")
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = strings.TrimSpace(p.DefaultModel)
	}
	if model == "" {
		model = DefaultGeminiModel
	}
	baseURL := strings.TrimRight(strings.TrimSpace(p.BaseURL), "/")
	if baseURL == "" {
		baseURL = defaultGeminiBaseURL
	}
	client := p.Client
	if client == nil {
		client = &http.Client{Timeout: 120 * time.Second}
	}

	if strings.HasPrefix(strings.ToLower(model), "imagen-") {
		return p.generateImagen(ctx, client, baseURL, apiKey, model, req)
	}
	return p.generateGeminiContent(ctx, client, baseURL, apiKey, model, req)
}

func (p *GeminiProvider) generateGeminiContent(ctx context.Context, client *http.Client, baseURL, apiKey, model string, req Request) (Result, error) {
	parts := []map[string]any{
		{"text": req.Prompt},
	}
	if refPath := strings.TrimSpace(req.ReferenceImage); refPath != "" {
		raw, err := os.ReadFile(refPath)
		if err != nil {
			return Result{}, apperr.Newf(apperr.Invalid, "cannot read reference_image: %v", err)
		}
		mimeType := http.DetectContentType(raw)
		if !strings.HasPrefix(mimeType, "image/") {
			return Result{}, apperr.New(apperr.Invalid, "reference_image is not a supported image")
		}
		parts = append(parts, map[string]any{
			"inlineData": map[string]any{
				"mimeType": mimeType,
				"data":     base64.StdEncoding.EncodeToString(raw),
			},
		})
	}

	genCfg := map[string]any{
		"responseModalities": []string{"IMAGE"},
	}
	imageCfg := map[string]any{}
	if ar := strings.TrimSpace(req.AspectRatio); ar != "" {
		imageCfg["aspectRatio"] = ar
	}
	if sz := strings.TrimSpace(req.Size); sz != "" {
		imageCfg["imageSize"] = sz
	}
	if len(imageCfg) > 0 {
		genCfg["imageConfig"] = imageCfg
	}

	payload := map[string]any{
		"contents": []map[string]any{
			{"parts": parts},
		},
		"generationConfig": genCfg,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return Result{}, err
	}

	endpoint := fmt.Sprintf("%s/v1beta/models/%s:generateContent", baseURL, url.PathEscape(model))
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return Result{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("x-goog-api-key", apiKey)

	resp, err := client.Do(httpReq)
	if err != nil {
		return Result{}, fmt.Errorf("gemini request failed: %w", err)
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return Result{}, fmt.Errorf("read gemini response: %w", err)
	}
	if resp.StatusCode >= 300 {
		return Result{}, fmt.Errorf("gemini API error (%d): %s", resp.StatusCode, strings.TrimSpace(string(respBody)))
	}

	var parsed struct {
		Candidates []struct {
			Content struct {
				Parts []struct {
					InlineData *struct {
						MIMEType string `json:"mimeType"`
						Data     string `json:"data"`
					} `json:"inlineData"`
				} `json:"parts"`
			} `json:"content"`
		} `json:"candidates"`
	}
	if err := json.Unmarshal(respBody, &parsed); err != nil {
		return Result{}, fmt.Errorf("decode gemini response: %w", err)
	}
	for _, c := range parsed.Candidates {
		for _, part := range c.Content.Parts {
			if part.InlineData != nil && part.InlineData.Data != "" {
				data, err := base64.StdEncoding.DecodeString(part.InlineData.Data)
				if err != nil {
					return Result{}, fmt.Errorf("decode gemini image data: %w", err)
				}
				mimeType := strings.TrimSpace(part.InlineData.MIMEType)
				if mimeType == "" {
					mimeType = http.DetectContentType(data)
				}
				return Result{
					Data:      data,
					MIMEType:  mimeType,
					Extension: extensionForMIME(mimeType),
					Provider:  ProviderGemini,
					Model:     model,
				}, nil
			}
		}
	}
	return Result{}, fmt.Errorf("gemini response did not include image data")
}

func (p *GeminiProvider) generateImagen(ctx context.Context, client *http.Client, baseURL, apiKey, model string, req Request) (Result, error) {
	params := map[string]any{
		"sampleCount": 1,
	}
	if ar := strings.TrimSpace(req.AspectRatio); ar != "" {
		params["aspectRatio"] = ar
	}
	if sz := strings.TrimSpace(req.Size); sz != "" {
		params["imageSize"] = sz
	}
	payload := map[string]any{
		"instances": []map[string]any{
			{"prompt": req.Prompt},
		},
		"parameters": params,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return Result{}, err
	}

	endpoint := fmt.Sprintf("%s/v1beta/models/%s:predict", baseURL, url.PathEscape(model))
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return Result{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("x-goog-api-key", apiKey)

	resp, err := client.Do(httpReq)
	if err != nil {
		return Result{}, fmt.Errorf("imagen request failed: %w", err)
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return Result{}, fmt.Errorf("read imagen response: %w", err)
	}
	if resp.StatusCode >= 300 {
		return Result{}, fmt.Errorf("imagen API error (%d): %s", resp.StatusCode, strings.TrimSpace(string(respBody)))
	}

	var parsed struct {
		Predictions []struct {
			BytesBase64Encoded string `json:"bytesBase64Encoded"`
			MIMEType           string `json:"mimeType"`
		} `json:"predictions"`
	}
	if err := json.Unmarshal(respBody, &parsed); err != nil {
		return Result{}, fmt.Errorf("decode imagen response: %w", err)
	}
	if len(parsed.Predictions) == 0 || parsed.Predictions[0].BytesBase64Encoded == "" {
		return Result{}, fmt.Errorf("imagen response did not include image data")
	}
	data, err := base64.StdEncoding.DecodeString(parsed.Predictions[0].BytesBase64Encoded)
	if err != nil {
		return Result{}, fmt.Errorf("decode imagen image data: %w", err)
	}
	mimeType := strings.TrimSpace(parsed.Predictions[0].MIMEType)
	if mimeType == "" {
		mimeType = http.DetectContentType(data)
	}
	return Result{
		Data:      data,
		MIMEType:  mimeType,
		Extension: extensionForMIME(mimeType),
		Provider:  ProviderGemini,
		Model:     model,
	}, nil
}
