//go:build linux

package devnode

import (
	"context"
	"crypto/rand"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/oplog"
)

const sampleProjectName = "Pruebas"

func newUUID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func gitEnv() []string {
	env := os.Environ()
	return append(env,
		"GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_AUTHOR_NAME=Dory Dev",
		"GIT_AUTHOR_EMAIL=dev@example.invalid",
		"GIT_COMMITTER_NAME=Dory Dev",
		"GIT_COMMITTER_EMAIL=dev@example.invalid",
	)
}

func runGit(ctx context.Context, dir string, args ...string) (string, error) {
	cmd := cmdexec.CommandContext(ctx, "git", args...)
	if dir != "" {
		cmd.Dir = dir
	}
	cmd.Env = gitEnv()
	out, err := cmd.CombinedOutput()
	if err != nil {
		return string(out), fmt.Errorf("git %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(string(out)))
	}
	return string(out), nil
}

// ensureSampleRepo creates the fictitious repository if it does not exist yet.
// An existing folder is kept as it is.
func ensureSampleRepo(ctx context.Context, dataDir string) (string, error) {
	path := filepath.Join(dataDir, "repos", "pruebas")
	if _, err := os.Stat(path); err == nil {
		return path, nil
	} else if !os.IsNotExist(err) {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return "", err
	}
	if _, err := runGit(ctx, "", "init", "-b", "main", path); err != nil {
		return "", err
	}
	files := map[string]string{
		"README.md":  "# Proyecto de pruebas\n\nRepositorio ficticio para probar Dory sin tocar proyectos reales.\n",
		"notas.md":   "# Notas\n\n- Revisar las tareas de ejemplo.\n- Probar los hilos de este entorno.\n",
		"datos.json": "{\n  \"nombre\": \"Proyecto de pruebas\",\n  \"elementos\": [\"uno\", \"dos\", \"tres\"]\n}\n",
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(path, name), []byte(content), 0o600); err != nil {
			return "", err
		}
	}
	config := [][]string{
		{"config", "user.name", "Dory Dev"},
		{"config", "user.email", "dev@example.invalid"},
		{"config", "commit.gpgsign", "false"},
		{"config", "tag.gpgsign", "false"},
	}
	for _, args := range config {
		if _, err := runGit(ctx, path, args...); err != nil {
			return "", err
		}
	}
	if _, err := runGit(ctx, path, "add", "--", "."); err != nil {
		return "", err
	}
	if _, err := runGit(ctx, path, "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-m", "Commit inicial"); err != nil {
		return "", err
	}
	return path, nil
}

// registerSampleProject writes the «Pruebas» project and its node location in
// the current operation-log transaction. If the slug is taken, it uses another.
func registerSampleProject(ctx context.Context, tx *oplog.Tx, nodeID, path, now string) (string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT slug FROM projects`)
	if err != nil {
		return "", err
	}
	slugs := map[string]bool{}
	for rows.Next() {
		var slug string
		if err := rows.Scan(&slug); err != nil {
			rows.Close()
			return "", err
		}
		slugs[slug] = true
	}
	if err := rows.Close(); err != nil {
		return "", err
	}
	if err := rows.Err(); err != nil {
		return "", err
	}
	slug := "pruebas"
	for n := 2; slugs[slug]; n++ {
		slug = fmt.Sprintf("pruebas-%d", n)
	}
	id := newUUID()
	if _, err := tx.Write("project", id, map[string]any{
		"slug": slug, "name": sampleProjectName,
		"description": "Proyecto de pruebas con datos ficticios",
		"icon":        "", "color": "",
		"created_at": now, "updated_at": now,
	}); err != nil {
		return "", err
	}
	if _, err := tx.Write("project_location", id+"/"+nodeID, map[string]any{
		"path": path, "created_at": now, "updated_at": now,
	}); err != nil {
		return "", err
	}
	return id, nil
}

func demoTime(now time.Time, offset time.Duration) string {
	return now.Add(offset).UTC().Format(time.RFC3339Nano)
}
