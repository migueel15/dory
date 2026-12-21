package runtime

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/data"
)

func TestMigrateThreadWithoutProject(t *testing.T) {
	ctx := t.Context()
	src, _ := manager(t)
	dst, dstStore := manager(t)

	thread := data.Thread{
		ID:       data.NewThreadID(),
		NodeID:   src.node,
		Provider: "replay",
		Mode:     "code",
		Status:   "idle",
	}
	saved, err := src.Register(ctx, thread, "", "")
	if err != nil {
		t.Fatalf("register thread: %v", err)
	}
	if _, err := src.db.ExecContext(ctx, `
		INSERT INTO thread_messages (id, thread_id, run_id, role, text, status, created_at, updated_at)
		VALUES ('m1', ?, 'r1', 'user', 'hola', 'done', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`, saved.ID); err != nil {
		t.Fatalf("insert message: %v", err)
	}

	pkg, err := src.ExportThread(ctx, saved.ID)
	if err != nil {
		t.Fatalf("ExportThread failed for thread without project: %v", err)
	}
	if pkg.Git != nil {
		t.Fatalf("expected nil Git state for thread without project, got %+v", pkg.Git)
	}
	if len(pkg.Messages) != 1 || pkg.Messages[0].Text != "hola" {
		t.Fatalf("unexpected exported messages: %+v", pkg.Messages)
	}

	if _, err := dstStore.Threads().Create(ctx, saved); err != nil {
		t.Fatalf("sync thread to destination store: %v", err)
	}

	res, err := dst.ImportThread(ctx, pkg, "")
	if err != nil {
		t.Fatalf("ImportThread failed for thread without project: %v", err)
	}
	wantDir := filepath.Join(dst.dataDir, "scratch", saved.ID)
	if res.WorktreePath != wantDir {
		t.Fatalf("WorktreePath = %q, want %q", res.WorktreePath, wantDir)
	}
	if info, err := os.Stat(wantDir); err != nil || !info.IsDir() {
		t.Fatalf("expected scratch dir %q to exist: err=%v", wantDir, err)
	}

	var gotDir string
	if err := dst.db.QueryRowContext(ctx, `SELECT worktree_path FROM thread_runtime WHERE thread_id = ?`, saved.ID).Scan(&gotDir); err != nil {
		t.Fatalf("query imported thread_runtime: %v", err)
	}
	if gotDir != wantDir {
		t.Fatalf("persisted worktree_path = %q, want %q", gotDir, wantDir)
	}

	var msgText string
	if err := dst.db.QueryRowContext(ctx, `SELECT text FROM thread_messages WHERE thread_id = ? AND id = 'm1'`, saved.ID).Scan(&msgText); err != nil {
		t.Fatalf("query imported message: %v", err)
	}
	if msgText != "hola" {
		t.Fatalf("imported message text = %q, want %q", msgText, "hola")
	}
}
