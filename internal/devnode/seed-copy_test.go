//go:build linux

package devnode

import (
	"bytes"
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func mustWrite(t *testing.T, ctx context.Context, log *oplog.Log, entity, id string, fields map[string]any) {
	t.Helper()
	if _, err := log.Write(ctx, entity, id, fields); err != nil {
		t.Fatalf("write %s %s: %v", entity, id, err)
	}
}

func mustExec(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.ExecContext(context.Background(), query, args...); err != nil {
		t.Fatalf("exec %q: %v", query, err)
	}
}

func buildTestSource(t *testing.T) (dir, node string, workerWorktree string) {
	t.Helper()
	ctx := context.Background()
	dir = t.TempDir()
	db, err := localdb.Open(ctx, filepath.Join(dir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	log, err := oplog.Open(ctx, db)
	if err != nil {
		db.Close()
		t.Fatal(err)
	}
	node = log.Node()
	repoID := oplog.RepositoryID("https://example.com/r1")
	ts1 := "2026-12-20T09:00:00Z"
	ts2 := "2026-12-24T10:00:00Z"
	mustWrite(t, ctx, log, "project", "p1", map[string]any{
		"slug": "p1", "name": "Proyecto uno", "description": "desc", "created_at": ts1, "updated_at": ts2,
	})
	mustWrite(t, ctx, log, "project", "p2", map[string]any{
		"slug": "p2", "name": "Proyecto dos", "created_at": ts1, "updated_at": ts1,
	})
	mustWrite(t, ctx, log, "repository", repoID, map[string]any{
		"project_id": "p1", "remote_url": "https://example.com/r1", "default_branch": "main",
		"created_at": ts1, "updated_at": ts2,
	})
	mustWrite(t, ctx, log, "task", "t1", map[string]any{
		"source": "internal", "external_id": "", "project_id": "p1", "repository_id": repoID,
		"title": "Tarea 1", "description": "d", "stage": "ready", "branch": "b1", "position": "a",
		"created_at": ts1, "updated_at": ts2,
	})
	mustWrite(t, ctx, log, "task", "t3", map[string]any{
		"source": "internal", "external_id": "", "project_id": "p1", "repository_id": repoID,
		"title": "Tarea 3", "created_at": ts1, "updated_at": ts1,
	})
	mustWrite(t, ctx, log, "task", "t2", map[string]any{
		"source": "internal", "external_id": "", "project_id": "p2",
		"title": "Tarea 2", "created_at": ts1, "updated_at": ts1,
	})
	mustWrite(t, ctx, log, "task_dependency", "t1/t3", map[string]any{
		"created_at": ts1,
	})
	mustWrite(t, ctx, log, "plan", "pl1", map[string]any{
		"task_id": "t1", "version": 1, "sections": map[string]any{"a": "b"},
		"open_questions": []any{"q"}, "author": "agent", "body_md": "# plan", "revision": 2,
		"created_at": ts1, "updated_at": ts2,
	})
	mustWrite(t, ctx, log, "memory", "m1", map[string]any{
		"scope": "project", "scope_id": "p1", "kind": "context", "title": "Memoria",
		"content": "contenido", "labels": []any{"x"}, "created_at": ts1, "updated_at": ts2,
	})
	mustWrite(t, ctx, log, "skill", "sk1", map[string]any{
		"name": "skill-uno", "description": "d", "body_md": "b", "files": map[string]any{"a": "b"},
		"version": 1, "targets": map[string]any{}, "source": "", "system_version": 0,
		"created_at": ts1, "updated_at": ts2,
	})
	mustWrite(t, ctx, log, "setting", "models.favorites", map[string]any{
		"value": "[\"claude\"]", "created_at": ts1, "updated_at": ts2,
	})
	mustWrite(t, ctx, log, "setting", "other.setting", map[string]any{
		"value": "no", "created_at": ts1, "updated_at": ts2,
	})

	threadBase := func(nodeID, projectID, taskID, title, provider string, extra map[string]any) map[string]any {
		fields := map[string]any{
			"node_id": nodeID, "provider": provider, "model": "m", "effort": "high",
			"runtime_mode": "full-access", "mode": "code", "title": title, "kind": "implement",
			"branch": "b", "created_at": ts1, "updated_at": ts2,
		}
		if projectID != "" {
			fields["project_id"] = projectID
		}
		if taskID != "" {
			fields["task_id"] = taskID
		}
		for k, v := range extra {
			fields[k] = v
		}
		return fields
	}
	mustWrite(t, ctx, log, "thread", "th1", threadBase(node, "p1", "t1", "Hilo uno", "claude", nil))
	mustWrite(t, ctx, log, "thread", "th2", threadBase(node, "p1", "", "En marcha", "claude", nil))
	mustWrite(t, ctx, log, "thread", "th3", threadBase(node, "p2", "t2", "Hilo dos", "claude", nil))
	mustWrite(t, ctx, log, "thread", "th4", threadBase(node, "", "", "Sin proyecto", "codex", map[string]any{
		"parent_id": "th3", "origin_id": "th3", "side_of": "th3",
	}))
	mustWrite(t, ctx, log, "thread", "th5", threadBase(node, "p1", "", "Archivado", "claude", map[string]any{
		"archived_at": ts2,
	}))
	mustWrite(t, ctx, log, "thread", "th6", threadBase(node, "p1", "", "Espera", "claude", nil))

	mustWrite(t, ctx, log, "thread_pull", "th1/"+repoID+"/7", map[string]any{
		"branch": "b1", "linked_by": "manual", "created_at": ts1, "updated_at": ts2,
	})
	mustWrite(t, ctx, log, "thread_pull", "th3/"+repoID+"/8", map[string]any{
		"branch": "b2", "created_at": ts1, "updated_at": ts2,
	})
	mustWrite(t, ctx, log, "artifact", "a1", map[string]any{
		"kind": "document", "title": "Documento", "project_id": "p1", "body": "hola", "revision": 1,
		"author": "user", "metadata": map[string]any{"k": "v"}, "created_at": ts1, "updated_at": ts2,
	})
	mustWrite(t, ctx, log, "artifact_link", "a1/th1", map[string]any{"created_at": ts1})
	mustWrite(t, ctx, log, "artifact_link", "a1/th3", map[string]any{"created_at": ts1})
	mustWrite(t, ctx, log, "artifact_data", "a1/k1", map[string]any{
		"value": "v1", "created_at": ts1, "updated_at": ts2, "deleted": 0,
	})

	// Local state and traps.
	workerWorktree = filepath.Join(dir, "scratch", "th1")
	if err := os.MkdirAll(workerWorktree, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(workerWorktree, "marker"), []byte("real"), 0o600); err != nil {
		t.Fatal(err)
	}
	mustExec(t, db, `INSERT INTO thread_state(thread_id,node_id,status,error,last_activity_at,updated_at) VALUES
		('th1', ?, 'idle', '', '2026-12-24T10:00:00Z', '2026-12-24T10:00:00Z'),
		('th2', ?, 'working', '', '2026-12-24T12:00:00Z', '2026-12-24T12:00:00Z'),
		('th3', ?, 'idle', '', '2026-12-20T09:00:00Z', '2026-12-20T09:00:00Z'),
		('th4', ?, 'idle', '', '2026-12-24T11:00:00Z', '2026-12-24T11:00:00Z'),
		('th5', ?, 'idle', '', '2026-12-24T13:00:00Z', '2026-12-24T13:00:00Z'),
		('th6', ?, 'waiting', '', '2026-12-24T11:30:00Z', '2026-12-24T11:30:00Z')`,
		node, node, node, node, node, node)
	mustExec(t, db, `INSERT INTO thread_runtime(thread_id,session_id,worktree_path,base_branch,reported_settings,session_provider,portable_history,last_turn_model,workspace_root)
		VALUES ('th1','sess-old',?,'prod','{}','claude',0,'{"provider":"claude","model":"m"}',?)`, workerWorktree, workerWorktree)
	mustExec(t, db, `INSERT INTO thread_messages(thread_id,id,run_id,role,text,status,streaming,created_at,updated_at)
		VALUES ('th1','msg1','run1','user','hola','delivered',1,'2026-12-24T10:00:00Z','2026-12-24T10:00:00Z')`)
	mustExec(t, db, `INSERT INTO thread_messages(thread_id,id,run_id,role,text,status,streaming,created_at,updated_at)
		VALUES ('th3','msg3','run3','user','fuera','delivered',0,'2026-12-20T09:00:00Z','2026-12-20T09:00:00Z')`)
	mustExec(t, db, `INSERT INTO thread_events(thread_id,seq,run_id,type,item_id,payload,created_at)
		VALUES ('th1',1,'run1','item.completed','msg1','{}','2026-12-24T10:00:00Z')`)
	mustExec(t, db, `INSERT INTO usage_turns(run_id,thread_id,provider,model,steps,input,cache_read,cache_write,output,reasoning,created_at)
		VALUES ('run1','th1','claude','m',1,10,2,0,5,1,'2026-12-24T10:00:00Z')`)
	mustExec(t, db, `INSERT INTO usage_steps(run_id,ordinal,model,subagent,input,cache_read,cache_write,output,reasoning)
		VALUES ('run1',1,'m','',10,2,0,5,1)`)
	mustExec(t, db, `INSERT INTO usage_parts(run_id,category,label,input,cache_read,cache_write,output)
		VALUES ('run1','user','u',1.5,0,0,0.5)`)
	mustExec(t, db, `INSERT INTO task_pulls(repo,ref,number,state,updated_at) VALUES (?, 'main', 7, 'open', '2026-12-24T10:00:00Z')`, repoID)
	mustExec(t, db, `INSERT INTO external_tasks_cache(task_id,external_id,repository_id,repo,number,title,state)
		VALUES ('t1','ext1',?,'r1',1,'Externa','open')`, repoID)
	mustExec(t, db, `INSERT INTO pr_file_reviews(repo,number,path,patch_hash,reviewed_at)
		VALUES (?, 7, 'a.go', 'hash', '2026-12-24T10:00:00Z')`, repoID)
	mustExec(t, db, `INSERT INTO artifact_versions(artifact_id,revision,title,body,author,created_at)
		VALUES ('a1',1,'Documento','hola','user','2026-12-24T10:00:00Z')`)

	// Traps that must never reach the new instance.
	mustExec(t, db, `INSERT INTO users(id,username,password_hash,created_at,updated_at) VALUES ('u1','root','hash','2026-12-20T09:00:00Z','2026-12-20T09:00:00Z')`)
	mustExec(t, db, `INSERT INTO sessions(id,user_id,secret_hash,expires_at,created_at,updated_at) VALUES ('s1','u1','sh','2099-01-01T00:00:00Z','2026-12-20T09:00:00Z','2026-12-20T09:00:00Z')`)
	mustExec(t, db, `INSERT INTO api_tokens(id,user_id,name,secret_hash,permissions,created_at,updated_at) VALUES ('tok1','u1','t','th','["read"]','2026-12-20T09:00:00Z','2026-12-20T09:00:00Z')`)
	mustExec(t, db, `INSERT INTO thread_queue(thread_id,run_id,position,text,created_at) VALUES ('th1','run1',0,'cola','2026-12-24T10:00:00Z')`)
	mustExec(t, db, `INSERT INTO thread_requests(id,thread_id,kind,created_at) VALUES ('req1','th1','question','2026-12-24T10:00:00Z')`)
	mustExec(t, db, `INSERT INTO peers(node_id,name,public_key,paired_at) VALUES ('peer1','par','pub','2026-12-20T09:00:00Z')`)
	mustExec(t, db, `INSERT INTO connector_credentials(connector_id,nonce,ciphertext,updated_at) VALUES ('c1',?,?,'2026-12-20T09:00:00Z')`, []byte("n"), []byte("c"))
	mustExec(t, db, `INSERT INTO connectors(id,slug,name,url,created_at,updated_at) VALUES ('c1','c1','Conector','https://x','2026-12-20T09:00:00Z','2026-12-20T09:00:00Z')`)
	mustExec(t, db, `INSERT INTO skill_states(skill_id,node_id,status,created_at,updated_at) VALUES ('sk1',?,'synced','2026-12-20T09:00:00Z','2026-12-20T09:00:00Z')`, node)
	mustExec(t, db, `INSERT INTO notices(id,title,created_at,updated_at) VALUES ('n1','aviso','2026-12-20T09:00:00Z','2026-12-20T09:00:00Z')`)

	for path, content := range map[string]string{
		filepath.Join(dir, "attachments", "th1", "a.txt"):         "hola",
		filepath.Join(dir, "attachments", "th3", "b.txt"):         "fuera",
		filepath.Join(dir, "attachments", "tasks", "t1", "c.txt"): "tarea",
		filepath.Join(dir, "blobs", "b1"):                         "blob",
		filepath.Join(dir, "whiteboard-previews", "w1.png"):       "png",
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.ExecContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	return dir, node, workerWorktree
}

func queryCount(t *testing.T, db *sql.DB, query string, args ...any) int {
	t.Helper()
	var n int
	if err := db.QueryRow(query, args...).Scan(&n); err != nil {
		t.Fatalf("query %q: %v", query, err)
	}
	return n
}

func openReader(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := localdb.OpenReader(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func TestSeedCopySanitizesAndPersistsTitle(t *testing.T) {
	ctx := context.Background()
	sourceDir, sourceNode, workerWorktree := buildTestSource(t)
	sourcePath := filepath.Join(sourceDir, "dory.db")
	before, err := os.ReadFile(sourcePath)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("DORY_DEV_SOURCE", sourceDir)

	dataDir := filepath.Join(t.TempDir(), "inst")
	var stderr bytes.Buffer
	if err := SeedInstance(ctx, dataDir, SeedCopy, 1, 2, &stderr); err != nil {
		t.Fatalf("seed: %v\nstderr: %s", err, stderr.String())
	}
	if !strings.Contains(stderr.String(), "semilla copy:") || !strings.Contains(stderr.String(), "hilos") {
		t.Fatalf("missing summary: %q", stderr.String())
	}
	after, err := os.ReadFile(sourcePath)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(before, after) {
		t.Fatal("source dory.db changed during copy")
	}

	destPath := filepath.Join(dataDir, "dory.db")
	reader := openReader(t, destPath)
	checkReplayTitleModel(t, reader)
	for _, table := range []string{"projects", "tasks", "threads", "memories", "plans", "skills", "artifacts", "artifact_data"} {
		if n := queryCount(t, reader, "SELECT COUNT(*) FROM "+table); n == 0 {
			t.Fatalf("%s is empty", table)
		}
	}
	for _, table := range []string{"users", "sessions", "api_tokens", "peers", "connector_credentials", "connectors", "thread_queue", "thread_requests", "skill_states", "notices"} {
		if n := queryCount(t, reader, "SELECT COUNT(*) FROM "+table); n != 0 {
			t.Fatalf("trap table %s has %d rows", table, n)
		}
	}
	if n := queryCount(t, reader, "SELECT COUNT(*) FROM ops WHERE node_id = ?", sourceNode); n != 0 {
		t.Fatalf("copied %d source ops", n)
	}
	var destNode string
	if err := reader.QueryRow("SELECT node_id FROM node_state WHERE id = 1").Scan(&destNode); err != nil {
		t.Fatal(err)
	}
	if destNode == sourceNode {
		t.Fatal("destination inherited source node id")
	}
	var pruebasID, pruebasSlug, pruebasName string
	if err := reader.QueryRow(`SELECT id, slug, name FROM projects WHERE name = ?`, sampleProjectName).Scan(&pruebasID, &pruebasSlug, &pruebasName); err != nil {
		t.Fatalf("Pruebas project missing: %v", err)
	}
	if pruebasSlug != "pruebas" || pruebasName != sampleProjectName {
		t.Fatalf("Pruebas project = %q %q", pruebasSlug, pruebasName)
	}
	var locationPath, locationNode string
	if err := reader.QueryRow(`SELECT path, node_id FROM project_locations WHERE project_id = ?`, pruebasID).Scan(&locationPath, &locationNode); err != nil {
		t.Fatalf("Pruebas location missing: %v", err)
	}
	if want := filepath.Join(dataDir, "repos", "pruebas"); locationPath != want || strings.Contains(locationPath, ".seeding") {
		t.Fatalf("Pruebas location path = %q, want %q", locationPath, want)
	}
	if locationNode != destNode {
		t.Fatalf("Pruebas location node = %q, want %q", locationNode, destNode)
	}
	if n := queryCount(t, reader, "SELECT COUNT(*) FROM threads WHERE id IN ('th3','th5','th6','th2')"); n != 0 {
		t.Fatalf("uncopied threads present: %d", n)
	}
	if n := queryCount(t, reader, "SELECT COUNT(*) FROM threads"); n != 2 {
		t.Fatalf("threads = %d, want 2", n)
	}
	if n := queryCount(t, reader, "SELECT COUNT(*) FROM threads WHERE node_id <> ?", destNode); n != 0 {
		t.Fatalf("%d threads have wrong node", n)
	}
	var parent, origin sql.NullString
	if err := reader.QueryRow("SELECT parent_id, coalesce(origin_id, side_of) FROM threads WHERE id = 'th4'").Scan(&parent, &origin); err != nil {
		t.Fatal(err)
	}
	if parent.Valid || origin.Valid {
		t.Fatalf("th4 kept uncopied parent/origin: %v %v", parent, origin)
	}
	for _, id := range []string{"th1", "th4"} {
		dir := filepath.Join(dataDir, "scratch", id)
		info, err := os.Stat(dir)
		if err != nil || !info.IsDir() {
			t.Fatalf("scratch folder %s missing: %v", id, err)
		}
	}
	if entries, err := os.ReadDir(filepath.Join(dataDir, "scratch", "th1")); err != nil || len(entries) != 0 {
		t.Fatalf("source worktree copied into scratch/th1: %v %v", entries, err)
	}
	var worktree, session, provider, base, root, lastModel string
	if err := reader.QueryRow(`SELECT worktree_path, session_id, session_provider, base_branch, workspace_root, last_turn_model FROM thread_runtime WHERE thread_id='th1'`).
		Scan(&worktree, &session, &provider, &base, &root, &lastModel); err != nil {
		t.Fatal(err)
	}
	if worktree != filepath.Join(dataDir, "scratch", "th1") || worktree == workerWorktree {
		t.Fatalf("worktree_path = %q", worktree)
	}
	if session != "" || provider != "" || base != "" || root != "" {
		t.Fatalf("runtime kept session data: %q %q %q %q", session, provider, base, root)
	}
	if !strings.Contains(lastModel, `"model":"m"`) {
		t.Fatalf("last_turn_model = %q", lastModel)
	}
	if n := queryCount(t, reader, `SELECT COUNT(*) FROM thread_state WHERE status NOT IN ('idle','error')`); n != 0 {
		t.Fatalf("%d thread_state rows with live status", n)
	}
	if n := queryCount(t, reader, `SELECT COUNT(*) FROM thread_state WHERE node_id <> ?`, destNode); n != 0 {
		t.Fatalf("%d thread_state rows with wrong node", n)
	}
	if n := queryCount(t, reader, `SELECT COUNT(*) FROM thread_messages`); n != 1 {
		t.Fatalf("thread_messages = %d, want 1", n)
	}
	if n := queryCount(t, reader, `SELECT COUNT(*) FROM thread_messages WHERE streaming <> 0`); n != 0 {
		t.Fatalf("messages kept streaming flag")
	}
	for table, want := range map[string]int{
		"thread_events": 1, "usage_turns": 1, "usage_steps": 1, "usage_parts": 1,
		"task_pulls": 1, "external_tasks_cache": 1, "pr_file_reviews": 1,
		"artifact_versions": 1, "artifact_links": 1, "artifact_data": 1,
		"thread_pulls": 1, "settings": 1,
	} {
		if n := queryCount(t, reader, "SELECT COUNT(*) FROM "+table); n != want {
			t.Fatalf("%s = %d, want %d", table, n, want)
		}
	}
	if n := queryCount(t, reader, `SELECT COUNT(*) FROM settings WHERE id='models.favorites'`); n != 1 {
		t.Fatal("favorites setting missing")
	}
	rows, err := reader.Query(`PRAGMA foreign_key_check`)
	if err != nil {
		t.Fatal(err)
	}
	if rows.Next() {
		t.Fatal("foreign_key_check reported violations")
	}
	rows.Close()

	for _, rel := range []string{
		"attachments/th1/a.txt", "attachments/tasks/t1/c.txt", "blobs/b1", "whiteboard-previews/w1.png",
	} {
		if _, err := os.Stat(filepath.Join(dataDir, filepath.FromSlash(rel))); err != nil {
			t.Fatalf("missing copied file %s: %v", rel, err)
		}
	}
	if _, err := os.Stat(filepath.Join(dataDir, "attachments", "th3")); !os.IsNotExist(err) {
		t.Fatalf("uncopied thread attachment exists: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dataDir, ".seeding")); !os.IsNotExist(err) {
		t.Fatalf("staging folder remains: %v", err)
	}

	// Editing the copied thread must still work through the oplog.
	db, err := localdb.Open(ctx, destPath)
	if err != nil {
		t.Fatal(err)
	}
	log, err := oplog.Open(ctx, db)
	if err != nil {
		db.Close()
		t.Fatal(err)
	}
	if log.Node() != destNode {
		t.Fatalf("log node = %q, want %q", log.Node(), destNode)
	}
	if _, err := log.Write(ctx, "thread", "th1", map[string]any{
		"title": "Título nuevo", "updated_at": "2026-12-24T15:00:00Z",
	}); err != nil {
		db.Close()
		t.Fatalf("edit copied thread: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	reader2 := openReader(t, destPath)
	var title string
	if err := reader2.QueryRow("SELECT title FROM threads WHERE id = 'th1'").Scan(&title); err != nil {
		t.Fatal(err)
	}
	if title != "Título nuevo" {
		t.Fatalf("title after edit = %q", title)
	}
}

func TestSeedCopyNewerSourceFallsBackToDemo(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	db, err := localdb.Open(ctx, filepath.Join(dir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	log, err := oplog.Open(ctx, db)
	if err != nil {
		db.Close()
		t.Fatal(err)
	}
	mustWrite(t, ctx, log, "project", "p1", map[string]any{
		"slug": "p1", "name": "P", "created_at": "2026-12-20T09:00:00Z", "updated_at": "2026-12-20T09:00:00Z",
	})
	mustExec(t, db, `INSERT INTO goose_db_version(version_id,is_applied) VALUES (9999,1)`)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DORY_DEV_SOURCE", dir)
	dataDir := filepath.Join(t.TempDir(), "inst")
	if err := SaveInstance(dataDir, Instance{ID: "x", DataDir: dataDir, Seed: "copy"}); err != nil {
		t.Fatal(err)
	}
	var stderr bytes.Buffer
	if err := SeedInstance(ctx, dataDir, SeedCopy, 1, 2, &stderr); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if !strings.Contains(stderr.String(), "datos ficticios") || !strings.Contains(stderr.String(), "versión") {
		t.Fatalf("warning missing: %q", stderr.String())
	}
	if !strings.Contains(stderr.String(), "semilla demo: 3 proyectos, 8 tareas, 6 hilos, 18 mensajes") {
		t.Fatalf("demo summary missing: %q", stderr.String())
	}
	inst, err := LoadInstance(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	if inst.Seed != SeedDemo {
		t.Fatalf("instance seed = %q, want demo", inst.Seed)
	}
	reader := openReader(t, filepath.Join(dataDir, "dory.db"))
	if n := queryCount(t, reader, "SELECT COUNT(*) FROM projects"); n != 3 {
		t.Fatalf("demo projects = %d, want 3", n)
	}
}

func TestSeedCopyMissingSourceFallsBackToDemo(t *testing.T) {
	ctx := context.Background()
	t.Setenv("DORY_DEV_SOURCE", t.TempDir())
	dataDir := filepath.Join(t.TempDir(), "inst")
	var stderr bytes.Buffer
	if err := SeedInstance(ctx, dataDir, SeedCopy, 1, 2, &stderr); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if !strings.Contains(stderr.String(), "datos ficticios") {
		t.Fatalf("warning missing: %q", stderr.String())
	}
	if !strings.Contains(stderr.String(), "semilla demo: 3 proyectos, 8 tareas, 6 hilos, 18 mensajes") {
		t.Fatalf("demo summary missing: %q", stderr.String())
	}
	reader := openReader(t, filepath.Join(dataDir, "dory.db"))
	if n := queryCount(t, reader, "SELECT COUNT(*) FROM projects"); n != 3 {
		t.Fatalf("demo projects = %d, want 3", n)
	}
}

func TestSeedCopyFailureKeepsOldData(t *testing.T) {
	ctx := context.Background()
	goodDir, _, _ := buildTestSource(t)
	t.Setenv("DORY_DEV_SOURCE", goodDir)
	dataDir := filepath.Join(t.TempDir(), "inst")
	if err := SaveInstance(dataDir, Instance{ID: "x", DataDir: dataDir, Seed: "copy"}); err != nil {
		t.Fatal(err)
	}
	if err := SeedInstance(ctx, dataDir, SeedCopy, 1, 2, &bytes.Buffer{}); err != nil {
		t.Fatalf("first seed: %v", err)
	}
	if err := SaveCredentials(dataDir, Credentials{Username: "dev", Password: "p", Token: "t"}); err != nil {
		t.Fatal(err)
	}
	oldDB, err := os.ReadFile(filepath.Join(dataDir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	oldFiles, err := os.ReadDir(filepath.Join(dataDir, "attachments", "th1"))
	if err != nil {
		t.Fatal(err)
	}
	if len(oldFiles) == 0 {
		t.Fatal("expected old attachment")
	}

	badDir := t.TempDir()
	badDB, err := localdb.Open(ctx, filepath.Join(badDir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := badDB.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(badDir, "blobs"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(filepath.Join(badDir, "blobs", "fifo"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DORY_DEV_SOURCE", badDir)
	if err := SeedInstance(ctx, dataDir, SeedCopy, 1, 2, &bytes.Buffer{}); err == nil {
		t.Fatal("seed with fifo should fail")
	}
	newDB, err := os.ReadFile(filepath.Join(dataDir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(oldDB, newDB) {
		t.Fatal("old dory.db changed after failed seed")
	}
	if _, err := os.Stat(filepath.Join(dataDir, "attachments", "th1", "a.txt")); err != nil {
		t.Fatalf("old attachment lost: %v", err)
	}
	if _, err := os.Stat(CredentialsPath(dataDir)); err != nil {
		t.Fatalf("old credentials lost: %v", err)
	}
	if _, err := os.Stat(dataDir + ".seeding"); !os.IsNotExist(err) {
		t.Fatalf("staging leftover: %v", err)
	}
	reader := openReader(t, filepath.Join(dataDir, "dory.db"))
	if n := queryCount(t, reader, "SELECT COUNT(*) FROM projects"); n != 3 {
		t.Fatalf("old data lost, projects = %d", n)
	}
}

func TestSeedRequiresStoppedInstance(t *testing.T) {
	ctx := context.Background()
	dataDir := filepath.Join(t.TempDir(), "inst")
	lock, ok, err := acquireLock(dataDir)
	if err != nil || !ok {
		t.Fatalf("acquireLock: %v %v", ok, err)
	}
	defer releaseLock(lock)
	if err := SeedInstance(ctx, dataDir, SeedEmpty, 1, 2, &bytes.Buffer{}); err == nil || !strings.Contains(err.Error(), "en marcha") {
		t.Fatalf("seed while locked err = %v", err)
	}
}
