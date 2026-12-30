package mcp

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/mesh"
	"github.com/migueel15/dory/internal/oplog"
)

type stubPeerLister []mesh.Peer

func (s stubPeerLister) Peers(context.Context) ([]mesh.Peer, error) { return s, nil }

func TestThreadMigrateValidation(t *testing.T) {
	ctx := t.Context()
	db, err := localdb.Open(ctx, filepath.Join(t.TempDir(), "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)

	th, err := store.Threads().Create(ctx, data.Thread{
		Title:    "hilo principal",
		NodeID:   "node-a",
		Provider: "claude",
	})
	if err != nil {
		t.Fatal(err)
	}
	sideOf := th.ID
	side, err := store.Threads().Create(ctx, data.Thread{
		Title:    "chat lateral",
		NodeID:   "node-a",
		Provider: "claude",
		SideOf:   &sideOf,
	})
	if err != nil {
		t.Fatal(err)
	}
	other, err := store.Threads().Create(ctx, data.Thread{
		Title:    "otro hilo",
		NodeID:   "node-a",
		Provider: "claude",
	})
	if err != nil {
		t.Fatal(err)
	}

	deps := &Deps{
		Store: store,
		Node:  Node{ID: "node-a", Name: "portatil"},
		Peers: stubPeerLister{
			{ID: "node-b", Name: "servidor", Connected: true},
			{ID: "node-c", Name: "apagado", Connected: false},
		},
	}
	call := agentCaller(t, deps, other.ID)

	tests := []struct {
		name string
		args map[string]any
		want string
	}{
		{
			name: "blank environment",
			args: map[string]any{"environment": "   "},
			want: "environment is required",
		},
		{
			name: "same environment",
			args: map[string]any{"environment": "portatil"},
			want: "ya está en ese entorno",
		},
		{
			name: "disconnected environment",
			args: map[string]any{"environment": "apagado"},
			want: "is not connected",
		},
		{
			name: "side thread rejected",
			args: map[string]any{"thread_id": side.ID, "environment": "servidor"},
			want: "chat lateral",
		},
		{
			name: "thread with side chat rejected",
			args: map[string]any{"thread_id": th.ID, "environment": "servidor"},
			want: "chat lateral",
		},
		{
			name: "mesh unavailable",
			args: map[string]any{"environment": "servidor"},
			want: "mesh no disponible",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			text, failed := call("thread_migrate", tc.args)
			if !failed {
				t.Fatalf("expected error containing %q, got success: %s", tc.want, text)
			}
			if !strings.Contains(text, tc.want) {
				t.Fatalf("error = %q, want substring %q", text, tc.want)
			}
		})
	}
}
