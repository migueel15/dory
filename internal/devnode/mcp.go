//go:build linux

package devnode

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

const inactiveMessage = "No hay instancia en marcha. Arráncala con start_service: scripts/dory-dev run"

type bearerTransport struct {
	token string
	base  http.RoundTripper
}

func (t bearerTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	clone := req.Clone(req.Context())
	clone.Header.Set("Authorization", "Bearer "+t.token)
	base := t.base
	if base == nil {
		base = http.DefaultTransport
	}
	return base.RoundTrip(clone)
}

// ActiveInstance returns the instance of a worktree only while its
// supervisor is alive.
func ActiveInstance(dataDir string) (Instance, error) {
	inst, err := LoadInstance(dataDir)
	if err != nil {
		return Instance{}, errors.New(inactiveMessage)
	}
	if inst.Status != StatusReady || checkSupervisor(dataDir, inst.SupervisorPID) != nil {
		return Instance{}, errors.New(inactiveMessage)
	}
	return inst, nil
}

func mcpEndpoint(base, thread string) (string, error) {
	u, err := url.Parse(base)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return "", errors.New("mcp_url no es válida")
	}
	if thread != "" {
		q := u.Query()
		q.Set("thread", thread)
		u.RawQuery = q.Encode()
	}
	return u.String(), nil
}

func connectMCP(ctx context.Context, base, token, thread string) (*sdk.ClientSession, error) {
	endpoint, err := mcpEndpoint(base, thread)
	if err != nil {
		return nil, err
	}
	transport := &sdk.StreamableClientTransport{
		Endpoint:             endpoint,
		HTTPClient:           &http.Client{Transport: bearerTransport{token: token}},
		DisableStandaloneSSE: true,
		MaxRetries:           -1,
	}
	client := sdk.NewClient(&sdk.Implementation{Name: "dory-dev", Version: "1.0.0"}, nil)
	session, err := client.Connect(ctx, transport, nil)
	if err != nil {
		return nil, fmt.Errorf("conectar con el MCP de la instancia: %w", err)
	}
	return session, nil
}

func listSessionTools(ctx context.Context, session *sdk.ClientSession) ([]*sdk.Tool, error) {
	var tools []*sdk.Tool
	for tool, err := range session.Tools(ctx, nil) {
		if err != nil {
			return nil, err
		}
		tools = append(tools, tool)
	}
	return tools, nil
}

func listAllTools(ctx context.Context, base, token, thread string) ([]*sdk.Tool, error) {
	fetch := func(thread string) ([]*sdk.Tool, error) {
		session, err := connectMCP(ctx, base, token, thread)
		if err != nil {
			return nil, err
		}
		defer session.Close()
		return listSessionTools(ctx, session)
	}
	first, err := fetch(thread)
	if err != nil {
		return nil, err
	}
	if thread == "" {
		return first, nil
	}
	// A chat thread hides code tools; list without the thread to include them.
	second, err := fetch("")
	if err != nil {
		return nil, err
	}
	seen := make(map[string]bool, len(first))
	out := make([]*sdk.Tool, 0, len(first))
	for _, tool := range append(first, second...) {
		if tool == nil || seen[tool.Name] {
			continue
		}
		seen[tool.Name] = true
		out = append(out, tool)
	}
	return out, nil
}

func firstSentence(text string) string {
	text = strings.TrimSpace(text)
	if text == "" {
		return ""
	}
	if i := strings.IndexByte(text, '\n'); i >= 0 {
		text = strings.TrimSpace(text[:i])
	}
	for i := 0; i < len(text); i++ {
		switch text[i] {
		case '.', '!', '?':
			if i+1 == len(text) || text[i+1] == ' ' || text[i+1] == '\t' {
				return strings.TrimSpace(text[:i+1])
			}
		}
	}
	return text
}

func filterTools(tools []*sdk.Tool, filter string) []*sdk.Tool {
	filter = strings.ToLower(filter)
	if filter == "" {
		return tools
	}
	var out []*sdk.Tool
	for _, tool := range tools {
		if strings.Contains(strings.ToLower(tool.Name), filter) ||
			strings.Contains(strings.ToLower(tool.Description), filter) {
			out = append(out, tool)
		}
	}
	return out
}

// ListTools prints the name and first sentence of every MCP tool.
func ListTools(ctx context.Context, base, token, thread, filter string, out io.Writer) error {
	tools, err := listAllTools(ctx, base, token, thread)
	if err != nil {
		return err
	}
	for _, tool := range filterTools(tools, filter) {
		fmt.Fprintf(out, "%s: %s\n", tool.Name, firstSentence(tool.Description))
	}
	return nil
}

func decodeArguments(raw string) (map[string]any, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "null" {
		return map[string]any{}, nil
	}
	var args map[string]any
	if err := json.Unmarshal([]byte(raw), &args); err != nil {
		return nil, fmt.Errorf("argumentos JSON inválidos: %w", err)
	}
	if args == nil {
		args = map[string]any{}
	}
	return args, nil
}

func imageExt(mimeType string) string {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "image/png":
		return ".png"
	case "image/jpeg", "image/jpg":
		return ".jpg"
	case "image/gif":
		return ".gif"
	case "image/webp":
		return ".webp"
	case "image/svg+xml":
		return ".svg"
	}
	if _, sub, ok := strings.Cut(strings.ToLower(mimeType), "/"); ok {
		var b strings.Builder
		for _, r := range sub {
			if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '+' {
				b.WriteRune(r)
			}
		}
		if b.Len() > 0 {
			return "." + b.String()
		}
	}
	return ".png"
}

func saveImage(dataDir string, data []byte, mimeType string, now time.Time) (string, error) {
	dir := filepath.Join(dataDir, "out")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return "", err
	}
	base := now.UTC().Format("20060102-150405")
	ext := imageExt(mimeType)
	for n := 0; ; n++ {
		name := base + ext
		if n > 0 {
			name = fmt.Sprintf("%s-%d%s", base, n, ext)
		}
		path := filepath.Join(dir, name)
		f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		if _, err := f.Write(data); err != nil {
			f.Close()
			os.Remove(path)
			return "", err
		}
		if err := f.Close(); err != nil {
			return "", err
		}
		return path, nil
	}
}

func printResult(res *sdk.CallToolResult, dataDir string, out, errOut io.Writer) error {
	writer := out
	if res.IsError {
		writer = errOut
	}
	for _, content := range res.Content {
		switch c := content.(type) {
		case *sdk.TextContent:
			fmt.Fprintln(writer, c.Text)
		case *sdk.ImageContent:
			path, err := saveImage(dataDir, c.Data, c.MIMEType, time.Now())
			if err != nil {
				return err
			}
			fmt.Fprintln(writer, path)
		}
	}
	return nil
}

// CallTool invokes one MCP tool. A non-nil error means the tool or protocol
// failed; its text is already written to errOut for tool errors.
func CallTool(ctx context.Context, dataDir, base, token, thread, tool, rawArgs string, out, errOut io.Writer) (bool, error) {
	args, err := decodeArguments(rawArgs)
	if err != nil {
		return false, err
	}
	useThread := thread
	session, err := connectMCP(ctx, base, token, useThread)
	if err != nil {
		return false, err
	}
	defer func() {
		if session != nil {
			session.Close()
		}
	}()
	if useThread != "" {
		tools, listErr := listSessionTools(ctx, session)
		if listErr == nil {
			found := false
			for _, item := range tools {
				if item != nil && item.Name == tool {
					found = true
					break
				}
			}
			if !found {
				// Hidden by the thread profile; call without it to include every tool.
				session.Close()
				session = nil
				session, err = connectMCP(ctx, base, token, "")
				if err != nil {
					return false, err
				}
			}
		}
	}
	res, err := session.CallTool(ctx, &sdk.CallToolParams{Name: tool, Arguments: args})
	if err != nil {
		return false, err
	}
	if res == nil {
		return false, errors.New("el MCP no devolvió resultado")
	}
	if err := printResult(res, dataDir, out, errOut); err != nil {
		return res.IsError, err
	}
	return res.IsError, nil
}

// InstanceForCall returns the active instance and its token for an MCP call.
func InstanceForCall(dataDir string) (Instance, string, error) {
	inst, err := ActiveInstance(dataDir)
	if err != nil {
		return Instance{}, "", err
	}
	creds, err := LoadCredentials(dataDir)
	if err != nil {
		return Instance{}, "", err
	}
	if creds.Token == "" {
		return Instance{}, "", errors.New("credentials.json no tiene token")
	}
	return inst, creds.Token, nil
}
