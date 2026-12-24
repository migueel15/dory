//go:build linux

package devnode

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

type mcpTestServer struct {
	mu       sync.Mutex
	auth     []string
	threads  []string
	requests int
	handler  func(r *http.Request) *sdk.Server
	server   *httptest.Server
}

func newMCPTestServer(t *testing.T, pageSize int, build func(name string) *sdk.Server, choose func(thread string) *sdk.Server) *mcpTestServer {
	t.Helper()
	ts := &mcpTestServer{handler: func(r *http.Request) *sdk.Server {
		thread := r.URL.Query().Get("thread")
		if choose != nil {
			if srv := choose(thread); srv != nil {
				return srv
			}
		}
		if build != nil {
			return build("full")
		}
		return nil
	}}
	h := sdk.NewStreamableHTTPHandler(func(r *http.Request) *sdk.Server {
		ts.mu.Lock()
		ts.auth = append(ts.auth, r.Header.Get("Authorization"))
		ts.threads = append(ts.threads, r.URL.Query().Get("thread"))
		ts.requests++
		ts.mu.Unlock()
		return ts.handler(r)
	}, &sdk.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	ts.server = httptest.NewServer(h)
	t.Cleanup(ts.server.Close)
	return ts
}

func makeServer(pageSize int, tools func(*sdk.Server)) *sdk.Server {
	srv := sdk.NewServer(&sdk.Implementation{Name: "test", Version: "1"}, &sdk.ServerOptions{PageSize: pageSize})
	if tools != nil {
		tools(srv)
	}
	return srv
}

func addEchoTools(srv *sdk.Server) {
	sdk.AddTool(srv, &sdk.Tool{Name: "echo", Description: "Echoes text back. Second sentence."}, func(_ context.Context, _ *sdk.CallToolRequest, in struct {
		Text string `json:"text"`
	}) (*sdk.CallToolResult, any, error) {
		return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: "echo:" + in.Text}}}, nil, nil
	})
	sdk.AddTool(srv, &sdk.Tool{Name: "fail", Description: "Always fails."}, func(_ context.Context, _ *sdk.CallToolRequest, _ struct{}) (*sdk.CallToolResult, any, error) {
		return &sdk.CallToolResult{IsError: true, Content: []sdk.Content{&sdk.TextContent{Text: "boom"}}}, nil, nil
	})
	sdk.AddTool(srv, &sdk.Tool{Name: "image", Description: "Returns an image."}, func(_ context.Context, _ *sdk.CallToolRequest, _ struct{}) (*sdk.CallToolResult, any, error) {
		return &sdk.CallToolResult{Content: []sdk.Content{&sdk.ImageContent{MIMEType: "image/jpeg", Data: []byte("fake-jpeg")}}}, nil, nil
	})
	sdk.AddTool(srv, &sdk.Tool{Name: "chat_only", Description: "Chat tool description."}, func(_ context.Context, _ *sdk.CallToolRequest, _ struct{}) (*sdk.CallToolResult, any, error) {
		return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: "chat"}}}, nil, nil
	})
	sdk.AddTool(srv, &sdk.Tool{Name: "code_only", Description: "Code tool description."}, func(_ context.Context, _ *sdk.CallToolRequest, _ struct{}) (*sdk.CallToolResult, any, error) {
		return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: "code"}}}, nil, nil
	})
}

func TestCallToolResultErrorImageAndRequest(t *testing.T) {
	ts := newMCPTestServer(t, 0, nil, func(thread string) *sdk.Server {
		if thread == "chat" {
			return makeServer(0, func(srv *sdk.Server) {
				sdk.AddTool(srv, &sdk.Tool{Name: "chat_only", Description: "Chat tool description."}, func(_ context.Context, _ *sdk.CallToolRequest, _ struct{}) (*sdk.CallToolResult, any, error) {
					return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: "chat"}}}, nil, nil
				})
			})
		}
		return makeServer(0, addEchoTools)
	})
	dataDir := t.TempDir()
	token := "secret-token"
	ctx := t.Context()

	var out, errOut bytes.Buffer
	isErr, err := CallTool(ctx, dataDir, ts.server.URL+"/mcp", token, "", "echo", `{"text":"hola"}`, &out, &errOut)
	if err != nil || isErr {
		t.Fatalf("echo: isErr=%v err=%v errOut=%q", isErr, err, errOut.String())
	}
	if strings.TrimSpace(out.String()) != "echo:hola" {
		t.Fatalf("echo out = %q", out.String())
	}

	out.Reset()
	errOut.Reset()
	isErr, err = CallTool(ctx, dataDir, ts.server.URL+"/mcp", token, "", "fail", "", &out, &errOut)
	if err != nil || !isErr {
		t.Fatalf("fail: isErr=%v err=%v", isErr, err)
	}
	if out.Len() != 0 || strings.TrimSpace(errOut.String()) != "boom" {
		t.Fatalf("fail out=%q errOut=%q", out.String(), errOut.String())
	}

	out.Reset()
	errOut.Reset()
	isErr, err = CallTool(ctx, dataDir, ts.server.URL+"/mcp", token, "", "image", "", &out, &errOut)
	if err != nil || isErr {
		t.Fatalf("image: isErr=%v err=%v", isErr, err)
	}
	imagePath := strings.TrimSpace(out.String())
	if !strings.HasSuffix(imagePath, ".jpg") {
		t.Fatalf("image path = %q", imagePath)
	}
	data, err := os.ReadFile(imagePath)
	if err != nil || string(data) != "fake-jpeg" {
		t.Fatalf("image file = %q err=%v", data, err)
	}
	info, err := os.Stat(filepath.Dir(imagePath))
	if err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("out dir mode = %v err=%v", info.Mode().Perm(), err)
	}

	// A hidden code tool on a chat thread is still callable without the thread.
	out.Reset()
	errOut.Reset()
	isErr, err = CallTool(ctx, dataDir, ts.server.URL+"/mcp", token, "chat", "code_only", "", &out, &errOut)
	if err != nil || isErr || strings.TrimSpace(out.String()) != "code" {
		t.Fatalf("code_only with chat thread: isErr=%v err=%v out=%q errOut=%q", isErr, err, out.String(), errOut.String())
	}

	ts.mu.Lock()
	defer ts.mu.Unlock()
	if ts.requests == 0 {
		t.Fatal("no requests reached the server")
	}
	for _, auth := range ts.auth {
		if auth != "Bearer "+token {
			t.Fatalf("Authorization = %q", auth)
		}
	}
	seenThread := false
	for _, thread := range ts.threads {
		if thread == "chat" {
			seenThread = true
		}
	}
	if !seenThread {
		t.Fatalf("thread query not sent: %v", ts.threads)
	}
}

func TestCallToolInvalidJSONDoesNotRequest(t *testing.T) {
	ts := newMCPTestServer(t, 0, func(string) *sdk.Server { return makeServer(0, addEchoTools) }, nil)
	var out, errOut bytes.Buffer
	isErr, err := CallTool(t.Context(), t.TempDir(), ts.server.URL+"/mcp", "tok", "", "echo", "{bad", &out, &errOut)
	if err == nil || isErr {
		t.Fatalf("invalid JSON: isErr=%v err=%v", isErr, err)
	}
	if !strings.Contains(err.Error(), "JSON") {
		t.Fatalf("error = %v", err)
	}
	ts.mu.Lock()
	defer ts.mu.Unlock()
	if ts.requests != 0 {
		t.Fatalf("server received %d requests for invalid JSON", ts.requests)
	}
}

func TestSaveImageDoesNotOverwriteSameSecond(t *testing.T) {
	dataDir := t.TempDir()
	now := time.Date(2026, 12, 24, 10, 11, 12, 0, time.UTC)
	first, err := saveImage(dataDir, []byte("one"), "image/png", now)
	if err != nil {
		t.Fatal(err)
	}
	second, err := saveImage(dataDir, []byte("two"), "image/png", now)
	if err != nil {
		t.Fatal(err)
	}
	if first == second {
		t.Fatalf("same path %q", first)
	}
	if !strings.HasSuffix(first, ".png") || !strings.HasSuffix(second, ".png") {
		t.Fatalf("paths = %q %q", first, second)
	}
	for path, want := range map[string]string{first: "one", second: "two"} {
		data, err := os.ReadFile(path)
		if err != nil || string(data) != want {
			t.Fatalf("%s = %q err=%v", path, data, err)
		}
	}
	info, err := os.Stat(filepath.Dir(first))
	if err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("dir mode = %v err=%v", info.Mode().Perm(), err)
	}
}

func TestListToolsPaginationFilterAndHidden(t *testing.T) {
	ts := newMCPTestServer(t, 2, nil, func(thread string) *sdk.Server {
		if thread == "chat" {
			return makeServer(2, func(srv *sdk.Server) {
				sdk.AddTool(srv, &sdk.Tool{Name: "chat_only", Description: "Chat tool description. More."}, func(_ context.Context, _ *sdk.CallToolRequest, _ struct{}) (*sdk.CallToolResult, any, error) {
					return &sdk.CallToolResult{}, nil, nil
				})
			})
		}
		return makeServer(2, addEchoTools)
	})
	var out bytes.Buffer
	if err := ListTools(t.Context(), ts.server.URL+"/mcp", "tok", "", "", &out); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 5 {
		t.Fatalf("list lines = %d: %q", len(lines), out.String())
	}
	if !strings.Contains(out.String(), "echo: Echoes text back.\n") {
		t.Fatalf("first sentence not shortened: %q", out.String())
	}
	if strings.Contains(out.String(), "Second sentence") {
		t.Fatalf("list includes second sentence: %q", out.String())
	}

	out.Reset()
	if err := ListTools(t.Context(), ts.server.URL+"/mcp", "tok", "chat", "CODE", &out); err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(out.String()) != "code_only: Code tool description." {
		t.Fatalf("filtered hidden list = %q", out.String())
	}

	out.Reset()
	if err := ListTools(t.Context(), ts.server.URL+"/mcp", "tok", "chat", "", &out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "code_only") || !strings.Contains(out.String(), "chat_only") {
		t.Fatalf("list with chat thread misses tools: %q", out.String())
	}
}

func TestActiveInstanceNeedsLiveSupervisor(t *testing.T) {
	dir := t.TempDir()
	if err := SaveInstance(dir, Instance{Status: StatusReady, SupervisorPID: 999999, MCPURL: "http://127.0.0.1:1/mcp"}); err != nil {
		t.Fatal(err)
	}
	if _, err := ActiveInstance(dir); err == nil || !strings.Contains(err.Error(), inactiveMessage) {
		t.Fatalf("stale ready instance error = %v", err)
	}
	if err := SaveInstance(dir, Instance{Status: StatusStopped}); err != nil {
		t.Fatal(err)
	}
	if _, err := ActiveInstance(dir); err == nil {
		t.Fatal("stopped instance accepted")
	}
}

func TestDecodeArguments(t *testing.T) {
	args, err := decodeArguments("")
	if err != nil || len(args) != 0 {
		t.Fatalf("empty args = %v err=%v", args, err)
	}
	args, err = decodeArguments(`{"a":1}`)
	if err != nil || args["a"] != float64(1) {
		t.Fatalf("args = %v err=%v", args, err)
	}
	if _, err := decodeArguments("nope"); err == nil {
		t.Fatal("invalid JSON accepted")
	}
}
