package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
)

func TestMCPServersValidate(t *testing.T) {
	valid := Settings{MCPServers: []harness.MCPServer{{Name: "zenda", Command: "zenda", Enabled: true}}}
	if err := valid.validateMCPServers(); err != nil {
		t.Fatalf("valid servers rejected: %v", err)
	}
	bad := []harness.MCPServer{
		{Name: "dory", Command: "zenda"},
		{Name: "Zenda", Command: "zenda"},
		{Name: "zen da", Command: "zenda"},
		{Name: "zenda", Command: " "},
	}
	for _, s := range bad {
		if err := (Settings{MCPServers: []harness.MCPServer{s}}).validateMCPServers(); err == nil {
			t.Fatalf("server %+v accepted", s)
		}
	}
	dup := Settings{MCPServers: []harness.MCPServer{{Name: "zenda", Command: "zenda"}, {Name: "zenda", Command: "otra"}}}
	if err := dup.validateMCPServers(); err == nil {
		t.Fatal("duplicate names accepted")
	}
}

func TestMCPServersPersistAndFilter(t *testing.T) {
	ctx := context.Background()
	db, err := localdb.Open(ctx, ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	store := nodestate.New(db)
	st := NewSettingsStore(store, Settings{})
	servers := []harness.MCPServer{
		{Name: "zenda", Command: "zenda", Args: []string{"mcp"}, Enabled: true},
		{Name: "off", Command: "off", Enabled: false},
	}
	if err := st.Set(Settings{MCPServers: servers}); err != nil {
		t.Fatal(err)
	}
	reloaded := NewSettingsStore(store, Settings{})
	if got := reloaded.Get().MCPServers; len(got) != 2 {
		t.Fatalf("persisted servers = %+v", got)
	}
	enabled := reloaded.MCPServers()
	if len(enabled) != 1 || enabled[0].Name != "zenda" {
		t.Fatalf("enabled servers = %+v", enabled)
	}
}

func TestMCPServersPutNeedsAdmin(t *testing.T) {
	ctx := context.Background()
	db, err := localdb.Open(ctx, ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	st := NewSettingsStore(nodestate.New(db), Settings{})
	srv := &Server{Settings: st}
	mux := http.NewServeMux()
	srv.mountSettings(mux)
	body := `{"mcp_servers":[{"name":"zenda","command":"zenda","args":["mcp"],"enabled":true}]}`

	put := func(ctx context.Context) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPut, "/api/nodes/local/settings", strings.NewReader(body))
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req.WithContext(ctx))
		return rec
	}
	if rec := put(ctx); rec.Code != http.StatusForbidden {
		t.Fatalf("write token changed the servers: %d %s", rec.Code, rec.Body)
	}
	if rec := put(auth.AsPeer(ctx, "test")); rec.Code != http.StatusOK {
		t.Fatalf("admin could not change the servers: %d %s", rec.Code, rec.Body)
	}
	if got := st.Get().MCPServers; len(got) != 1 || got[0].Name != "zenda" {
		t.Fatalf("servers not saved: %+v", got)
	}
}
