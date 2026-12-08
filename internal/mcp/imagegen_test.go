package mcp

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/imagegen"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/runtime"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

type stubImageProvider struct {
	name string
	res  imagegen.Result
	got  imagegen.Request
}

func (s *stubImageProvider) Name() string { return s.name }
func (s *stubImageProvider) Generate(_ context.Context, req imagegen.Request) (imagegen.Result, error) {
	s.got = req
	return s.res, nil
}

func TestGenerateImageTool(t *testing.T) {
	png := []byte{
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
	stub := &stubImageProvider{
		name: "stub",
		res:  imagegen.Result{Data: png, MIMEType: "image/png", Extension: ".png", Provider: "stub", Model: "stub-1"},
	}
	svc := imagegen.NewService(func() imagegen.Config {
		return imagegen.Config{DefaultProvider: "stub"}
	})
	svc.Register("stub", func(imagegen.Config) (imagegen.Provider, error) { return stub, nil })

	ctx := t.Context()
	dir := t.TempDir()
	db, err := localdb.Open(ctx, filepath.Join(dir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	state := nodestate.New(db)
	rt := runtime.NewManager(db, store, log.Node(), dir, state, nil)

	cat := buildCatalog(&Deps{Runtime: rt, ImageGen: svc}, false, false)
	def := cat.byName["generate_image"]
	if def == nil {
		t.Fatal("generate_image tool not registered")
	}

	callCtx := auth.AsPeer(context.WithValue(ctx, threadKey{}, "thread-1"), "node-1")
	args, _ := json.Marshal(map[string]any{
		"prompt":       "a serene lake",
		"title":        "Lake",
		"aspect_ratio": "16:9",
	})
	res, err := def.call(callCtx, args)
	if err != nil {
		t.Fatalf("call failed: %v", err)
	}
	if res.IsError {
		if tc, ok := res.Content[0].(*sdk.TextContent); ok {
			t.Fatalf("tool returned error: %s", tc.Text)
		}
		t.Fatalf("tool returned error: %+v", res.Content)
	}
	tc, ok := res.Content[0].(*sdk.TextContent)
	if !ok {
		t.Fatalf("expected TextContent, got %T", res.Content[0])
	}
	var out struct {
		Status      string `json:"status"`
		Provider    string `json:"provider"`
		Model       string `json:"model"`
		ImageRender struct {
			AttachmentID string `json:"attachment_id"`
			Name         string `json:"name"`
			Title        string `json:"title"`
		} `json:"image_render"`
	}
	if err := json.Unmarshal([]byte(tc.Text), &out); err != nil {
		t.Fatalf("unmarshal result: %v (%s)", err, tc.Text)
	}
	if out.Status != "shown" || out.Provider != "stub" || out.Model != "stub-1" {
		t.Fatalf("unexpected output: %+v", out)
	}
	if out.ImageRender.AttachmentID == "" || out.ImageRender.Title != "Lake" || out.ImageRender.Name != "generated-image.png" {
		t.Fatalf("unexpected image_render: %+v", out.ImageRender)
	}
	if stub.got.Prompt != "a serene lake" || stub.got.AspectRatio != "16:9" {
		t.Fatalf("unexpected provider request: %+v", stub.got)
	}
}
