package mcp

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/runtime"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestShowVideoTool(t *testing.T) {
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

	def := buildCatalog(&Deps{Runtime: rt}, false, false).byName["show_video"]
	if def == nil {
		t.Fatal("show_video tool not registered")
	}
	callCtx := auth.AsPeer(context.WithValue(ctx, threadKey{}, "thread-1"), "node-1")
	call := func(args map[string]any) (string, bool) {
		t.Helper()
		raw, _ := json.Marshal(args)
		res, err := def.call(callCtx, raw)
		if err != nil {
			t.Fatalf("call failed: %v", err)
		}
		tc, ok := res.Content[0].(*sdk.TextContent)
		if !ok {
			t.Fatalf("expected TextContent, got %T", res.Content[0])
		}
		return tc.Text, res.IsError
	}

	write := func(name string, data []byte) string {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, data, 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}

	webm := write("clip.webm", []byte{0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81})
	mp4 := write("clip.mp4", []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm'})

	for _, tc := range []struct {
		path, name, title string
	}{
		{webm, "clip.webm", "Grabación"},
		{mp4, "clip.mp4", ""},
	} {
		text, isErr := call(map[string]any{"path": tc.path, "title": tc.title})
		if isErr {
			t.Fatalf("show_video %s failed: %s", tc.name, text)
		}
		var out struct {
			Status      string `json:"status"`
			VideoRender struct {
				AttachmentID string `json:"attachment_id"`
				Name         string `json:"name"`
				Title        string `json:"title"`
			} `json:"video_render"`
		}
		if err := json.Unmarshal([]byte(text), &out); err != nil {
			t.Fatalf("unmarshal result: %v (%s)", err, text)
		}
		if out.Status != "shown" || out.VideoRender.AttachmentID == "" || out.VideoRender.Name != tc.name || out.VideoRender.Title != tc.title {
			t.Fatalf("unexpected output: %+v", out)
		}
	}

	reject := func(name string, args map[string]any, want string) {
		t.Helper()
		text, isErr := call(args)
		if !isErr || !strings.Contains(text, want) {
			t.Fatalf("%s: want error containing %q, got isErr=%v text=%q", name, want, isErr, text)
		}
	}
	reject("relative", map[string]any{"path": "clip.webm"}, "absolute")
	reject("other type", map[string]any{"path": write("notes.txt", []byte("1a45dfa3"))}, "supported video")
	reject("false webm extension", map[string]any{"path": write("fake.webm", []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p'})}, "supported video")
	reject("false mp4 extension", map[string]any{"path": write("fake.mp4", []byte{0x1a, 0x45, 0xdf, 0xa3})}, "supported video")

	bigPath := write("big.mp4", []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p'})
	if err := os.Truncate(bigPath, 25<<20+1); err != nil {
		t.Fatal(err)
	}
	reject("too large", map[string]any{"path": bigPath}, "25 MB")
}
