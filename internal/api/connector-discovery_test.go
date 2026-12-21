package api

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestConnectorDiscovery(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	for file, content := range map[string]string{
		".gemini/config/mcp_config.json": `{"mcpServers":{"Adobe":{"serverUrl":"https://example.org/mcp","headers":{"Authorization":"Bearer secret-test"}},"dory":{"url":"http://localhost:7700"},"Desktop":{"command":"private-command"}}}`,
		".codex/config.toml":             "[mcp_servers.docs]\nurl='https://example.org/docs'\n",
		".claude.json":                   `{"mcpServers":{"Private":{"url":"https://example.org?token=hidden-value"}}}`,
		".config/opencode/opencode.json": `{"mcp":{"Local":{"type":"remote","url":"http://localhost:5000"}}}`,
	} {
		path := filepath.Join(home, file)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	s, mux := newConnectorAPIServer(t)
	path := "/api/nodes/local/connector-discovery"
	body := connectorCall(t, mux, "GET", path, "", 200).Body.String()
	for _, key := range []string{"Adobe", "Desktop", "Local", "docs", "Private"} {
		if !strings.Contains(body, key) {
			t.Errorf("missing %s", key)
		}
	}
	for _, key := range []string{"secret-test", "private-command", "hidden-value", "7700"} {
		if strings.Contains(body, key) {
			t.Errorf("exposed %s", key)
		}
	}
	req := `{"name":"Adobe","source":"Antigravity","url":"https://example.org/mcp","bearer":true}`
	connectorCall(t, mux, "POST", path, req, 201)
	c, err := s.ConnectorCatalog.GetBySlug(t.Context(), "adobe")
	if err != nil || c.Enabled || c.OwnerNode != "node-a" {
		t.Fatal(c, err)
	}
	cred, ok, err := s.ConnectorVault.Get(t.Context(), c.ID)
	if err != nil || !ok || cred.BearerToken != "secret-test" {
		t.Fatal("missing local token")
	}
}
