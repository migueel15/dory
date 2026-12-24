package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/appartifact"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/browser"
	"github.com/migueel15/dory/internal/htmlrender"
	"github.com/migueel15/dory/internal/imagegen"
	"github.com/migueel15/dory/internal/mcp/toolindex"
	"github.com/migueel15/dory/internal/runtime"
)

type askInput struct {
	Question  string             `json:"question,omitempty" jsonschema:"A single free question; prefer questions"`
	Questions []runtime.Question `json:"questions,omitempty" jsonschema:"One or more questions, each with a short header and 2-4 options; the user may also answer freely"`
}

// questions joins question and questions; a lone question repeated in
// questions keeps only the richer entry, so the user is not asked twice.
func (in askInput) questions() []runtime.Question {
	q := strings.TrimSpace(in.Question)
	if q == "" || slices.ContainsFunc(in.Questions, func(x runtime.Question) bool { return strings.TrimSpace(x.Question) == q }) {
		return in.Questions
	}
	return append([]runtime.Question{{Question: in.Question}}, in.Questions...)
}

type secretInput struct {
	Label       string                `json:"label" jsonschema:"Short title, e.g. sudo password"`
	Reason      string                `json:"reason" jsonschema:"Why you need it, in the user's language"`
	URL         string                `json:"url,omitempty" jsonschema:"Page where the user can get the value"`
	Placeholder string                `json:"placeholder,omitempty"`
	Fields      []runtime.SecretField `json:"fields,omitempty" jsonschema:"1-8 values asked together (e.g. account id + token); omit for a single value"`
	Value       string                `json:"value,omitempty" jsonschema:"A secret the user already pasted in the chat: saved to a file without asking"`
	TimeoutS    int                   `json:"timeout_s,omitempty" jsonschema:"Seconds to wait, default 600, max 3600"`
}

const secretHelp = "Ask the user for private values (passwords, sudo, tokens, API keys, PINs, 2FA codes, account ids) with a secure form; never ask for them in the chat. " +
	"The values never reach you: each is saved to an owner-only file deleted after 24h, and you get its path ({status:saved, file} or files by field name). " +
	"Read a file only inside the command that needs it and never print it, e.g. sudo -S -p '' cmd < \"$file\" or tool --token \"$(cat \"$file\")\". " +
	"Other statuses: declined, timed_out, cancelled, with a note."

type htmlSource struct {
	HTML string `json:"html,omitempty" jsonschema:"Inline page, at most 512000 bytes"`
	Path string `json:"path,omitempty" jsonschema:"Absolute .html file path, instead of html"`
}

type htmlInput struct {
	htmlSource
	Title  string `json:"title" jsonschema:"Short title shown above the page"`
	Height int    `json:"height" jsonschema:"Frame height in CSS pixels, 80 to 2000; use the content_height from html_preview"`
}

type imageInput struct {
	Path  string `json:"path" jsonschema:"Absolute path to an image file on disk (png, jpg, webp, gif, avif, svg)"`
	Title string `json:"title,omitempty" jsonschema:"Short optional caption or title shown with the image"`
}

type videoInput struct {
	Path  string `json:"path" jsonschema:"Absolute path to a video file on disk (webm or mp4)"`
	Title string `json:"title,omitempty" jsonschema:"Short optional caption or title shown with the video"`
}

type generateImageInput struct {
	Prompt         string `json:"prompt" jsonschema:"Detailed description of the image to generate or edit"`
	Title          string `json:"title,omitempty" jsonschema:"Short optional caption or title shown with the image"`
	AspectRatio    string `json:"aspect_ratio,omitempty" jsonschema:"Optional aspect ratio, e.g. 1:1, 16:9, 9:16, 4:3, 3:4"`
	Size           string `json:"size,omitempty" jsonschema:"Optional output size, e.g. 1024x1024, 1K, 2K"`
	ReferenceImage string `json:"reference_image,omitempty" jsonschema:"Optional absolute path to a local reference image to edit or guide generation"`
	Provider       string `json:"provider,omitempty" jsonschema:"Optional provider override (codex or gemini); defaults to the node setting"`
	Model          string `json:"model,omitempty" jsonschema:"Optional model override for the selected provider"`
}

type htmlPreviewInput struct {
	htmlSource
	ArtifactID string `json:"artifact_id,omitempty" jsonschema:"Preview an app artifact by ID instead of html/path"`
	Width      int    `json:"width,omitempty" jsonschema:"CSS pixels, 240 to 1600; default 728, about 390 for phones"`
	Light      bool   `json:"light,omitempty" jsonschema:"Light theme; default dark"`
}

// previewResult is html_preview's answer: the capture and its measures.
type previewResult struct {
	png  []byte
	info string
}

func addUITools(ts *toolset, s *Deps) {
	ts.group("ui", toolindex.ScopeAll)
	add(ts, "ask_user", "Ask the user questions with options and wait for the answers in the chat. Use it when you need an answer or approval before you can continue.", func(ctx context.Context, in askInput) (any, error) {
		id, _ := ctx.Value(threadKey{}).(string)
		if id == "" {
			return nil, apperr.New(apperr.Invalid, "ask_user only works inside a Dory thread")
		}
		qs := in.questions()
		if len(qs) == 0 {
			return nil, apperr.New(apperr.Invalid, "ask_user needs a question")
		}
		answers, err := s.Runtime.Ask(ctx, id, qs)
		if err != nil {
			return nil, err
		}
		out := make([]map[string]any, len(qs))
		for i, q := range qs {
			var a []string
			if i < len(answers) {
				a = answers[i]
			}
			out[i] = map[string]any{"question": q.Question, "answer": a}
		}
		return map[string]any{"answers": out}, nil
	})

	add(ts, "ask_user_async", "Ask the user questions with options without waiting: it returns at once and the answers arrive later as input of the user. Use it only when you can keep working on independent steps meanwhile; never for an approval you need first. The result only confirms publication: never assume an answer or poll for it.", func(ctx context.Context, in askInput) (any, error) {
		id, _ := ctx.Value(threadKey{}).(string)
		if id == "" {
			return nil, apperr.New(apperr.Invalid, "ask_user_async only works inside a Dory thread")
		}
		qs := in.questions()
		if len(qs) == 0 {
			return nil, apperr.New(apperr.Invalid, "ask_user_async needs a question")
		}
		request, err := s.Runtime.AskAsync(ctx, id, qs)
		if err != nil {
			return nil, err
		}
		return map[string]any{"accepted": true, "request_id": request}, nil
	})

	add(ts, "request_secret", secretHelp, func(ctx context.Context, in secretInput) (any, error) {
		id, _ := ctx.Value(threadKey{}).(string)
		if id == "" {
			return nil, apperr.New(apperr.Invalid, "request_secret only works inside a Dory thread")
		}
		if in.Value != "" {
			return s.Runtime.SaveSecret(in.Value)
		}
		p := runtime.SecretPrompt{Label: in.Label, Reason: in.Reason, URL: in.URL, Placeholder: in.Placeholder, Fields: in.Fields}
		if err := p.Validate(); err != nil {
			return nil, err
		}
		timeout := 600 * time.Second
		if in.TimeoutS > 0 {
			timeout = time.Duration(min(in.TimeoutS, 3600)) * time.Second
		}
		return s.Runtime.RequestSecret(ctx, id, p, timeout)
	})

	add(ts, "html_preview", "Check an HTML page before render_html, or preview an app artifact by artifact_id: returns a PNG at the given width, content_height and console output. Use it with render_html for mockups or interactive pages that mermaid or vega-lite blocks cannot express. "+htmlrender.Guide, func(ctx context.Context, in htmlPreviewInput) (any, error) {
		if s.Browser == nil {
			return nil, apperr.New(apperr.Unavailable, "this node has no browser to preview with")
		}
		width := htmlrender.ColumnWidth
		if in.Width != 0 {
			width = min(max(in.Width, 240), 1600)
		}
		var p browser.Preview
		if strings.TrimSpace(in.ArtifactID) != "" {
			if in.HTML != "" || in.Path != "" {
				return nil, apperr.New(apperr.Invalid, "pass artifact_id or html/path, not both")
			}
			a, err := s.Artifacts.Get(ctx, strings.TrimSpace(in.ArtifactID))
			if err != nil {
				return nil, err
			}
			if a.Kind != "app" {
				return nil, apperr.Newf(apperr.Invalid, "artifact %q (kind %q) is not previewable", a.ID, a.Kind)
			}
			doc, err := appartifact.RenderApp(a.Body, !in.Light)
			if err != nil {
				return nil, err
			}
			p, err = previewArtifactDoc(ctx, s.Browser, doc, width)
			if err != nil {
				return nil, err
			}
		} else {
			page, err := htmlrender.Read(in.HTML, in.Path)
			if err != nil {
				return nil, err
			}
			p, err = s.Browser.Preview(ctx, htmlrender.Document(page, !in.Light), width)
			if err != nil {
				return nil, err
			}
		}
		info, _ := json.Marshal(map[string]any{"content_height": p.ContentHeight, "captured_height": p.CapturedHeight, "width": width, "console": p.Console})
		return previewResult{png: p.PNG, info: string(info)}, nil
	})

	add(ts, "render_html", "Show a finished HTML page (chart, diagram, table, mockup) inline in this thread, above your final reply, in a sandboxed frame. Do not announce or restate the page. Check it first with html_preview. "+htmlrender.Guide, func(ctx context.Context, in htmlInput) (any, error) {
		id, _ := ctx.Value(threadKey{}).(string)
		if id == "" {
			return nil, apperr.New(apperr.Invalid, "render_html only works inside a Dory thread")
		}
		page, err := htmlrender.Read(in.HTML, in.Path)
		if err != nil {
			return nil, err
		}
		title := strings.TrimSpace(in.Title)
		if title == "" || len(title) > htmlrender.MaxTitle {
			return nil, apperr.Newf(apperr.Invalid, "title must have 1 to %d characters", htmlrender.MaxTitle)
		}
		if in.Height < htmlrender.MinHeight || in.Height > htmlrender.MaxHeight {
			return nil, apperr.Newf(apperr.Invalid, "height must be between %d and %d", htmlrender.MinHeight, htmlrender.MaxHeight)
		}
		a, err := s.Runtime.SaveAttachment(id, "page.html", "text/html", strings.NewReader(page))
		if err != nil {
			return nil, err
		}
		return map[string]any{"status": "shown", "html_render": map[string]any{"attachment_id": a.ID, "title": title, "height": in.Height}}, nil
	})

	add(ts, "show_image", "Show an image file (generated image, screenshot, diagram) inline in this thread so the user can view, open and download it. Use this instead of linking a local file:// path.", func(ctx context.Context, in imageInput) (any, error) {
		id, _ := ctx.Value(threadKey{}).(string)
		if id == "" {
			return nil, apperr.New(apperr.Invalid, "show_image only works inside a Dory thread")
		}
		path := strings.TrimSpace(in.Path)
		if path == "" || !filepath.IsAbs(path) {
			return nil, apperr.New(apperr.Invalid, "path must be an absolute file path")
		}
		title := strings.TrimSpace(in.Title)
		if len(title) > 200 {
			return nil, apperr.New(apperr.Invalid, "title must be at most 200 characters")
		}
		info, err := os.Stat(path)
		if err != nil {
			return nil, apperr.Newf(apperr.Invalid, "cannot read image: %v", err)
		}
		if !info.Mode().IsRegular() {
			return nil, apperr.New(apperr.Invalid, "path must point to a regular file")
		}
		f, err := os.Open(path)
		if err != nil {
			return nil, apperr.Newf(apperr.Invalid, "cannot open image: %v", err)
		}
		defer f.Close()
		contentType := detectImageMIME(path, f)
		if contentType == "" {
			return nil, apperr.New(apperr.Invalid, "file is not a supported image (png, jpg, webp, gif, avif, svg)")
		}
		if _, err := f.Seek(0, io.SeekStart); err != nil {
			return nil, err
		}
		a, err := s.Runtime.SaveAttachment(id, filepath.Base(path), contentType, f)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"status": "shown",
			"image_render": map[string]any{
				"attachment_id": a.ID,
				"name":          a.Name,
				"title":         title,
			},
		}, nil
	})

	add(ts, "show_video", "Show a WebM or MP4 video file inline in this thread so the user can play, open and download it. Use this instead of linking a local file:// path.", func(ctx context.Context, in videoInput) (any, error) {
		id, _ := ctx.Value(threadKey{}).(string)
		if id == "" {
			return nil, apperr.New(apperr.Invalid, "show_video only works inside a Dory thread")
		}
		path := strings.TrimSpace(in.Path)
		if path == "" || !filepath.IsAbs(path) {
			return nil, apperr.New(apperr.Invalid, "path must be an absolute file path")
		}
		title := strings.TrimSpace(in.Title)
		if len(title) > 200 {
			return nil, apperr.New(apperr.Invalid, "title must be at most 200 characters")
		}
		info, err := os.Stat(path)
		if err != nil {
			return nil, apperr.Newf(apperr.Invalid, "cannot read video: %v", err)
		}
		if !info.Mode().IsRegular() {
			return nil, apperr.New(apperr.Invalid, "path must point to a regular file")
		}
		if info.Size() > 25<<20 {
			return nil, apperr.New(apperr.Invalid, "video must be at most 25 MB")
		}
		f, err := os.Open(path)
		if err != nil {
			return nil, apperr.Newf(apperr.Invalid, "cannot open video: %v", err)
		}
		defer f.Close()
		contentType := detectVideoMIME(path, f)
		if contentType == "" {
			return nil, apperr.New(apperr.Invalid, "file is not a supported video (webm or mp4)")
		}
		if _, err := f.Seek(0, io.SeekStart); err != nil {
			return nil, err
		}
		a, err := s.Runtime.SaveAttachment(id, filepath.Base(path), contentType, f)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"status": "shown",
			"video_render": map[string]any{
				"attachment_id": a.ID,
				"name":          a.Name,
				"title":         title,
			},
		}, nil
	})

	add(ts, "generate_image", "Generate an image from a prompt (or edit one with reference_image) using the configured image provider (codex or gemini); it shows the result inline automatically.", func(ctx context.Context, in generateImageInput) (any, error) {
		id, _ := ctx.Value(threadKey{}).(string)
		if id == "" {
			return nil, apperr.New(apperr.Invalid, "generate_image only works inside a Dory thread")
		}
		if s.ImageGen == nil {
			return nil, apperr.New(apperr.Unavailable, "image generation is not configured on this node")
		}
		prompt := strings.TrimSpace(in.Prompt)
		if prompt == "" {
			return nil, apperr.New(apperr.Invalid, "prompt is required")
		}
		title := strings.TrimSpace(in.Title)
		if len(title) > 200 {
			return nil, apperr.New(apperr.Invalid, "title must be at most 200 characters")
		}
		refImage := strings.TrimSpace(in.ReferenceImage)
		if refImage != "" && !filepath.IsAbs(refImage) {
			return nil, apperr.New(apperr.Invalid, "reference_image must be an absolute file path")
		}
		res, err := s.ImageGen.Generate(ctx, in.Provider, imagegen.Request{
			Prompt:         prompt,
			AspectRatio:    in.AspectRatio,
			Size:           in.Size,
			ReferenceImage: refImage,
			Model:          in.Model,
		})
		if err != nil {
			return nil, err
		}
		ext := res.Extension
		if ext == "" {
			ext = ".png"
		}
		fileName := "generated-image" + ext
		a, err := s.Runtime.SaveAttachment(id, fileName, res.MIMEType, bytes.NewReader(res.Data))
		if err != nil {
			return nil, err
		}
		out := map[string]any{
			"status": "shown",
			"image_render": map[string]any{
				"attachment_id": a.ID,
				"name":          a.Name,
				"title":         title,
			},
			"provider": res.Provider,
		}
		if res.Model != "" {
			out["model"] = res.Model
		}
		return out, nil
	})
}

func detectVideoMIME(path string, r io.Reader) string {
	ext := strings.ToLower(filepath.Ext(path))
	var head [12]byte
	n, _ := io.ReadFull(r, head[:])
	switch ext {
	case ".webm":
		if n >= 4 && bytes.Equal(head[:4], []byte{0x1a, 0x45, 0xdf, 0xa3}) {
			return "video/webm"
		}
	case ".mp4":
		if n >= 8 && bytes.Equal(head[4:8], []byte("ftyp")) {
			return "video/mp4"
		}
	}
	return ""
}

func detectImageMIME(path string, r io.Reader) string {
	ext := strings.ToLower(filepath.Ext(path))
	if ext == ".svg" {
		return "image/svg+xml"
	}
	var head [512]byte
	n, _ := io.ReadFull(r, head[:])
	detected := http.DetectContentType(head[:n])
	if strings.HasPrefix(detected, "image/") {
		return detected
	}
	if byExt := mime.TypeByExtension(ext); strings.HasPrefix(byExt, "image/") {
		if semi := strings.IndexByte(byExt, ';'); semi >= 0 {
			byExt = strings.TrimSpace(byExt[:semi])
		}
		return byExt
	}
	return ""
}

func previewArtifactDoc(ctx context.Context, b *browser.Manager, doc string, width int) (browser.Preview, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return browser.Preview{}, err
	}
	mux := http.NewServeMux()
	mux.Handle("GET /api/artifact-libs/", http.StripPrefix("/api/artifact-libs/", appartifact.LibHandler()))
	mux.HandleFunc("GET /render", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", appartifact.CSP)
		_, _ = io.WriteString(w, doc)
	})
	srv := &http.Server{Handler: mux}
	go func() { _ = srv.Serve(ln) }()
	defer func() { _ = srv.Close() }()
	return b.PreviewURL(ctx, "http://"+ln.Addr().String()+"/render", width)
}
