package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/mcp/toolindex"
	"github.com/migueel15/dory/internal/nodestate"
)

func TestMCPDeferredToolsSetting(t *testing.T) {
	// A node without saved settings starts with deferred tools on.
	var builtin *SettingsStore
	if !builtin.Get().MCPDeferredTools {
		t.Fatal("mcp_deferred_tools must default to true")
	}

	ctx := context.Background()
	db, err := localdb.Open(ctx, ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	store := nodestate.New(db)
	st := NewSettingsStore(store, Settings{MCPDeferredTools: true})

	if err := st.Set(Settings{MCPDeferredTools: false}); err != nil {
		t.Fatal(err)
	}
	if got := NewSettingsStore(store, Settings{MCPDeferredTools: true}).Get(); got.MCPDeferredTools {
		t.Fatal("mcp_deferred_tools was not persisted as false")
	}
}

func TestMCPToolsStats(t *testing.T) {
	ctx := context.Background()
	db, err := localdb.Open(ctx, ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	s := &Server{
		Settings: NewSettingsStore(nodestate.New(db), Settings{MCPDeferredTools: true}),
		MCPToolStats: func(mode toolindex.Mode) toolindex.ToolStats {
			if mode != toolindex.ModeCode {
				t.Errorf("unexpected mode %q", mode)
			}
			return toolindex.ToolStats{Total: 112, Core: 12, FullTokens: 14000, DeferredTokens: 2500}
		},
	}
	mux := http.NewServeMux()
	s.mountSettings(mux)

	for _, path := range []string{"/api/settings/mcp-tools", "/api/nodes/local/settings/mcp-tools"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: status %d: %s", path, rec.Code, rec.Body)
		}
		var stats toolindex.ToolStats
		if err := json.NewDecoder(rec.Body).Decode(&stats); err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		if stats.Total == 0 || stats.Core == 0 {
			t.Fatalf("%s: incomplete stats %+v", path, stats)
		}
		if stats.DeferredTokens >= stats.FullTokens {
			t.Fatalf("%s: deferred exposure must save tokens, got %+v", path, stats)
		}
	}
}
