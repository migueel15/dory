//go:build linux

package devnode

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/github"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func TestSeedDemo(t *testing.T) {
	ctx := context.Background()
	dataDir := filepath.Join(t.TempDir(), "inst")
	var stderr bytes.Buffer
	if err := SeedInstance(ctx, dataDir, SeedDemo, 1, 2, &stderr); err != nil {
		t.Fatalf("seed demo: %v\nstderr: %s", err, stderr.String())
	}
	if !strings.Contains(stderr.String(), "semilla demo: 3 proyectos, 8 tareas, 6 hilos, 18 mensajes") {
		t.Fatalf("unexpected summary: %q", stderr.String())
	}
	reader := openReader(t, filepath.Join(dataDir, "dory.db"))
	checkReplayTitleModel(t, reader)
	for table, want := range map[string]int{
		"projects": 3, "tasks": 8, "plans": 2, "memories": 3, "artifacts": 1,
		"threads": 6, "thread_state": 6, "thread_runtime": 6, "thread_messages": 18,
		"project_locations": 1, "repositories": 1, "thread_pulls": 2, "task_pulls": 3,
	} {
		if n := queryCount(t, reader, "SELECT COUNT(*) FROM "+table); n != want {
			t.Fatalf("%s = %d, want %d", table, n, want)
		}
	}
	rows, err := reader.Query(`PRAGMA foreign_key_check`)
	if err != nil {
		t.Fatal(err)
	}
	if rows.Next() {
		t.Fatal("foreign_key_check reported violations")
	}
	rows.Close()

	var pruebasID, pruebasSlug, pruebasName string
	if err := reader.QueryRow(`SELECT id, slug, name FROM projects WHERE name = ?`, sampleProjectName).Scan(&pruebasID, &pruebasSlug, &pruebasName); err != nil {
		t.Fatalf("Pruebas project: %v", err)
	}
	if pruebasSlug != "pruebas" || pruebasName != sampleProjectName {
		t.Fatalf("Pruebas project = %q %q", pruebasSlug, pruebasName)
	}
	var locationPath, locationNode string
	if err := reader.QueryRow(`SELECT path, node_id FROM project_locations WHERE project_id = ?`, pruebasID).Scan(&locationPath, &locationNode); err != nil {
		t.Fatalf("Pruebas location: %v", err)
	}
	repoPath := filepath.Join(dataDir, "repos", "pruebas")
	if locationPath != repoPath || strings.Contains(locationPath, ".seeding") {
		t.Fatalf("location path = %q, want %q", locationPath, repoPath)
	}
	if locationNode == "" {
		t.Fatal("location node is empty")
	}

	if n := queryCount(t, reader, `SELECT COUNT(*) FROM thread_state WHERE status = 'idle'`); n != 5 {
		t.Fatalf("idle threads = %d, want 5", n)
	}
	if n := queryCount(t, reader, `SELECT COUNT(*) FROM thread_state WHERE status = 'error' AND error <> ''`); n != 1 {
		t.Fatalf("error threads = %d, want 1", n)
	}
	rrows, err := reader.Query(`SELECT thread_id, worktree_path FROM thread_runtime`)
	if err != nil {
		t.Fatal(err)
	}
	for rrows.Next() {
		var id, path string
		if err := rrows.Scan(&id, &path); err != nil {
			t.Fatal(err)
		}
		want := filepath.Join(dataDir, "scratch", id)
		if path != want {
			t.Fatalf("worktree_path of %s = %q, want %q", id, path, want)
		}
		info, err := os.Stat(path)
		if err != nil || !info.IsDir() {
			t.Fatalf("scratch folder %s missing: %v", path, err)
		}
	}
	rrows.Close()
	if rows, err := reader.Query(`SELECT COUNT(*) FROM thread_messages WHERE tool LIKE '%"kind":"edit"%' AND role = 'tool'`); err != nil {
		t.Fatal(err)
	} else if !rows.Next() {
		t.Fatal("missing tool query")
	} else {
		var n int
		_ = rows.Scan(&n)
		rows.Close()
		if n != 1 {
			t.Fatalf("edit tool messages = %d, want 1", n)
		}
	}
	attachment := filepath.Join(dataDir, "attachments", demoThreadImageID, demoImageAttachmentID+"-maceta.png")
	data, err := os.ReadFile(attachment)
	if err != nil {
		t.Fatalf("demo image: %v", err)
	}
	if len(data) < 8 || !bytes.Equal(data[:8], []byte("\x89PNG\r\n\x1a\n")) {
		t.Fatal("demo attachment is not a PNG")
	}

	if out, err := runGit(ctx, repoPath, "rev-list", "--count", "HEAD"); err != nil || strings.TrimSpace(out) != "1" {
		t.Fatalf("commit count = %q, err = %v", out, err)
	}
	if out, err := runGit(ctx, repoPath, "symbolic-ref", "--short", "HEAD"); err != nil || strings.TrimSpace(out) != "main" {
		t.Fatalf("branch = %q, err = %v", out, err)
	}
	if out, err := runGit(ctx, repoPath, "remote"); err != nil || strings.TrimSpace(out) != "" {
		t.Fatalf("remotes = %q, err = %v", out, err)
	}
	if out, err := runGit(ctx, repoPath, "log", "-1", "--format=%an <%ae>"); err != nil || strings.TrimSpace(out) != "Dory Dev <dev@example.invalid>" {
		t.Fatalf("author = %q, err = %v", out, err)
	}

	// A demo thread can still be edited through the operation log.
	db, err := localdb.Open(ctx, filepath.Join(dataDir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	log, err := oplog.Open(ctx, db)
	if err != nil {
		db.Close()
		t.Fatal(err)
	}
	if _, err := log.Write(ctx, "thread", demoThreadLongID, map[string]any{
		"title": "Título cambiado", "updated_at": "2099-01-01T00:00:00Z",
	}); err != nil {
		db.Close()
		t.Fatalf("edit demo thread: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	reader2 := openReader(t, filepath.Join(dataDir, "dory.db"))
	var title string
	if err := reader2.QueryRow(`SELECT title FROM threads WHERE id = ?`, demoThreadLongID).Scan(&title); err != nil {
		t.Fatal(err)
	}
	if title != "Título cambiado" {
		t.Fatalf("title after edit = %q", title)
	}

	// Seeding again keeps whatever the user left in repos/pruebas.
	extra := filepath.Join(repoPath, "nuevo.txt")
	if err := os.WriteFile(extra, []byte("conservar"), 0o600); err != nil {
		t.Fatal(err)
	}
	stderr.Reset()
	if err := SeedInstance(ctx, dataDir, SeedDemo, 1, 2, &stderr); err != nil {
		t.Fatalf("reseed demo: %v", err)
	}
	got, err := os.ReadFile(extra)
	if err != nil || string(got) != "conservar" {
		t.Fatalf("extra file lost after reseed: %q %v", got, err)
	}
}

func TestSeedEmptyHasNoSampleProject(t *testing.T) {
	ctx := context.Background()
	dataDir := filepath.Join(t.TempDir(), "inst")
	var stderr bytes.Buffer
	if err := SeedInstance(ctx, dataDir, SeedEmpty, 1, 2, &stderr); err != nil {
		t.Fatalf("seed empty: %v", err)
	}
	reader := openReader(t, filepath.Join(dataDir, "dory.db"))
	checkReplayTitleModel(t, reader)
	for _, table := range []string{"projects", "tasks", "threads", "thread_messages"} {
		if n := queryCount(t, reader, "SELECT COUNT(*) FROM "+table); n != 0 {
			t.Fatalf("%s = %d, want 0", table, n)
		}
	}
	if _, err := os.Stat(filepath.Join(dataDir, "repos", "pruebas")); !os.IsNotExist(err) {
		t.Fatalf("empty seed created sample repository: %v", err)
	}
}

func TestSeedCopyKeepsExistingPruebasSlug(t *testing.T) {
	ctx := context.Background()
	sourceDir := t.TempDir()
	db, err := localdb.Open(ctx, filepath.Join(sourceDir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	log, err := oplog.Open(ctx, db)
	if err != nil {
		db.Close()
		t.Fatal(err)
	}
	ts := "2026-12-20T09:00:00Z"
	mustWrite(t, ctx, log, "project", "copiado", map[string]any{
		"slug": "pruebas", "name": "Pruebas copiadas", "created_at": ts, "updated_at": ts,
	})
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DORY_DEV_SOURCE", sourceDir)
	dataDir := filepath.Join(t.TempDir(), "inst")
	if err := SeedInstance(ctx, dataDir, SeedCopy, 1, 2, &bytes.Buffer{}); err != nil {
		t.Fatalf("seed copy: %v", err)
	}
	reader := openReader(t, filepath.Join(dataDir, "dory.db"))
	if n := queryCount(t, reader, `SELECT COUNT(*) FROM projects WHERE slug = 'pruebas' AND name = 'Pruebas copiadas'`); n != 1 {
		t.Fatalf("copied project lost its slug: %d", n)
	}
	var slug string
	if err := reader.QueryRow(`SELECT slug FROM projects WHERE name = 'Pruebas' AND id <> 'copiado'`).Scan(&slug); err != nil {
		t.Fatalf("new Pruebas project: %v", err)
	}
	if slug == "pruebas" || slug != "pruebas-2" {
		t.Fatalf("new Pruebas slug = %q, want pruebas-2", slug)
	}
}

func TestSeedDemoTaskPullsHaveNoNullFields(t *testing.T) {
	ctx := context.Background()
	dataDir := filepath.Join(t.TempDir(), "inst")
	if err := SeedInstance(ctx, dataDir, SeedDemo, 1, 2, &bytes.Buffer{}); err != nil {
		t.Fatalf("seed demo: %v", err)
	}
	reader := openReader(t, filepath.Join(dataDir, "dory.db"))
	rows, err := reader.Query(`SELECT data FROM task_pulls`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	sawLabels, sawReviewer := false, false
	count := 0
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			t.Fatal(err)
		}
		count++
		var fields map[string]any
		if err := json.Unmarshal([]byte(raw), &fields); err != nil {
			t.Fatal(err)
		}
		for key, value := range fields {
			if value == nil {
				t.Fatalf("task_pulls data has null %q: %s", key, raw)
			}
		}
		var pull github.Pull
		if err := json.Unmarshal([]byte(raw), &pull); err != nil {
			t.Fatal(err)
		}
		if pull.Labels == nil || pull.Issues == nil || pull.ApprovedBy == nil || pull.ChangesBy == nil ||
			pull.ReviewRequests == nil || pull.Assignees == nil || pull.LabelColors == nil || pull.RequiredApprovals == nil {
			t.Fatalf("task_pulls data decodes with nil list or object: %s", raw)
		}
		if len(pull.Labels) > 0 {
			sawLabels = true
		}
		if len(pull.ReviewRequests) > 0 {
			sawReviewer = true
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if count == 0 {
		t.Fatal("task_pulls is empty")
	}
	if !sawLabels || !sawReviewer {
		t.Fatalf("expected a pull with labels and a reviewer: labels=%v reviewer=%v", sawLabels, sawReviewer)
	}
}

func checkReplayTitleModel(t *testing.T, reader *sql.DB) {
	t.Helper()
	for key, want := range map[string]string{
		"title-model": `{"provider":"replay","model":"titulo"}`,
		"settings":    `{"threads":{"title_model":{"provider":"replay","model":"titulo"}}}`,
	} {
		var value string
		if err := reader.QueryRow(`SELECT value FROM node_kv WHERE key = ?`, key).Scan(&value); err != nil {
			t.Fatalf("%s: %v", key, err)
		}
		if value != want {
			t.Fatalf("%s = %s, want %s", key, value, want)
		}
	}
}
