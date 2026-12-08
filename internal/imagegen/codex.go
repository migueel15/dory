package imagegen

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/cmdexec"
)

// CodexProvider generates images using the local `codex exec` CLI with the
// `image_generation` feature enabled.
type CodexProvider struct {
	Binary       string
	DefaultModel string
}

// NewCodexProvider returns a CodexProvider using the `codex` binary in PATH.
func NewCodexProvider(defaultModel string) *CodexProvider {
	return &CodexProvider{
		Binary:       "codex",
		DefaultModel: strings.TrimSpace(defaultModel),
	}
}

func (p *CodexProvider) Name() string {
	return ProviderCodex
}

func (p *CodexProvider) Generate(ctx context.Context, req Request) (Result, error) {
	binary := strings.TrimSpace(p.Binary)
	if binary == "" {
		binary = "codex"
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = strings.TrimSpace(p.DefaultModel)
	}
	refImage := strings.TrimSpace(req.ReferenceImage)
	if refImage != "" {
		info, err := os.Stat(refImage)
		if err != nil || !info.Mode().IsRegular() {
			return Result{}, apperr.Newf(apperr.Invalid, "reference_image is not a readable file: %s", refImage)
		}
	}

	tempDir, err := os.MkdirTemp("", "dory-imagegen-codex-*")
	if err != nil {
		return Result{}, fmt.Errorf("create temp dir: %w", err)
	}
	defer os.RemoveAll(tempDir)

	outputName := "output.png"
	outputPath := filepath.Join(tempDir, outputName)
	prompt := buildCodexPrompt(req, outputPath)

	args := []string{
		"exec",
		"--ephemeral",
		"--skip-git-repo-check",
		"--sandbox", "workspace-write",
		"--enable", "image_generation",
		"--json",
		"-C", tempDir,
	}
	if model != "" {
		args = append(args, "-m", model)
	}
	if refImage != "" {
		args = append(args, "-i", refImage)
	}
	args = append(args, prompt)

	cmd := cmdexec.CommandContext(ctx, binary, args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		detail := strings.TrimSpace(stderr.String())
		if detail == "" {
			detail = strings.TrimSpace(stdout.String())
		}
		if len(detail) > 600 {
			detail = detail[len(detail)-600:]
		}
		if detail != "" {
			return Result{}, fmt.Errorf("codex image generation failed: %w: %s", err, detail)
		}
		return Result{}, fmt.Errorf("codex image generation failed: %w", err)
	}

	imgPath, err := findGeneratedImage(tempDir, outputPath)
	if err != nil {
		return Result{}, err
	}
	data, err := os.ReadFile(imgPath)
	if err != nil {
		return Result{}, fmt.Errorf("read generated image: %w", err)
	}
	if len(data) == 0 {
		return Result{}, fmt.Errorf("codex generated an empty image file")
	}
	mimeType := http.DetectContentType(data)
	if !strings.HasPrefix(mimeType, "image/") {
		mimeType = "image/png"
	}
	return Result{
		Data:      data,
		MIMEType:  mimeType,
		Extension: extensionForMIME(mimeType),
		Provider:  ProviderCodex,
		Model:     model,
	}, nil
}

func buildCodexPrompt(req Request, outputPath string) string {
	var b strings.Builder
	b.WriteString("Generate an image matching the following description and save the final PNG file to ")
	b.WriteString(outputPath)
	b.WriteString(".\n\nDescription:\n")
	b.WriteString(req.Prompt)
	if ar := strings.TrimSpace(req.AspectRatio); ar != "" {
		b.WriteString("\nAspect ratio: ")
		b.WriteString(ar)
	}
	if sz := strings.TrimSpace(req.Size); sz != "" {
		b.WriteString("\nSize: ")
		b.WriteString(sz)
	}
	b.WriteString("\n\nMake sure the final image is saved at ")
	b.WriteString(outputPath)
	b.WriteString(".")
	return b.String()
}

func findGeneratedImage(tempDir, preferred string) (string, error) {
	if info, err := os.Stat(preferred); err == nil && info.Mode().IsRegular() && info.Size() > 0 {
		return preferred, nil
	}
	entries, err := os.ReadDir(tempDir)
	if err != nil {
		return "", fmt.Errorf("read temp dir: %w", err)
	}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		ext := strings.ToLower(filepath.Ext(entry.Name()))
		switch ext {
		case ".png", ".jpg", ".jpeg", ".webp":
			p := filepath.Join(tempDir, entry.Name())
			if info, err := os.Stat(p); err == nil && info.Size() > 0 {
				return p, nil
			}
		}
	}
	return "", fmt.Errorf("codex did not produce an image file in %s", tempDir)
}
