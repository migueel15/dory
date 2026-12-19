package skills

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
)

func setup(t *testing.T) (*Reconciler, string) {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	db, err := localdb.Open(ctx, filepath.Join(dir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(dir, "home")
	return &Reconciler{Store: data.New(db, log), Node: log.Node(), Home: home, Locations: func() map[string]harness.SkillLocation {
		return map[string]harness.SkillLocation{
			"claude":      {Dir: filepath.Join(home, ".claude", "skills")},
			"codex":       {Dir: filepath.Join(home, ".codex", "skills")},
			"opencode":    {Dir: filepath.Join(home, ".config", "opencode", "skills")},
			"antigravity": {Dir: filepath.Join(home, ".gemini", "config", "skills"), ManagedSubdir: "antigravity-skills"},
		}
	}, State: nodestate.New(db), DataDir: dir,
		Installed: func(context.Context) []string { return []string{"claude", "codex"} }}, home
}

func read(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func writeText(t *testing.T, path, body string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func getSkill(t *testing.T, r *Reconciler, id string) data.Skill {
	t.Helper()
	s, err := r.Store.Skills().Get(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func saveSkill(t *testing.T, r *Reconciler, s data.Skill) data.Skill {
	t.Helper()
	saved, err := Save(t.Context(), r.Store, s)
	if err != nil {
		t.Fatal(err)
	}
	return saved
}

func reconcile(t *testing.T, r *Reconciler) {
	t.Helper()
	if err := r.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
}

func TestReconcileWritesUpdatesAndRemoves(t *testing.T) {
	ctx := context.Background()
	r, home := setup(t)
	s, err := Save(ctx, r.Store, data.Skill{Name: "commit-conventions", Description: "Commits", BodyMD: "Usa feat:", Files: map[string]string{"refs/ejemplo.md": "ejemplo"}})
	if err != nil {
		t.Fatal(err)
	}
	if err = r.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	claude := filepath.Join(home, ".claude", "skills", "commit-conventions")
	if got := read(t, filepath.Join(claude, "SKILL.md")); !strings.Contains(got, "name: commit-conventions") || !strings.Contains(got, "Usa feat:") {
		t.Fatalf("SKILL.md: %q", got)
	}
	if read(t, filepath.Join(home, ".codex", "skills", "commit-conventions", "refs", "ejemplo.md")) != "ejemplo" {
		t.Fatal("supporting file missing for codex")
	}

	s.BodyMD = "Usa fix:"
	if s, err = Save(ctx, r.Store, s); err != nil || s.Version != 2 {
		t.Fatalf("version %d %v", s.Version, err)
	}
	reconcile(t, r)
	if !strings.Contains(read(t, filepath.Join(claude, "SKILL.md")), "Usa fix:") {
		t.Fatal("update not written")
	}
	states, err := r.Store.SkillStates().List(ctx, data.Filter{Fields: map[string]any{"skill_id": s.ID}})
	if err != nil {
		t.Fatal(err)
	}
	if len(states) != 1 || states[0].Status != "synced" || states[0].Version != 2 {
		t.Fatalf("states %+v", states)
	}

	// Only claude: the codex copy goes away.
	s.Targets.Harnesses = []string{"claude"}
	saveSkill(t, r, s)
	reconcile(t, r)
	if _, err := os.Stat(filepath.Join(home, ".codex", "skills", "commit-conventions")); !os.IsNotExist(err) {
		t.Fatal("codex copy not removed")
	}

	if err := r.Store.Skills().Archive(ctx, s.ID); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r)
	if _, err := os.Stat(claude); !os.IsNotExist(err) {
		t.Fatal("archived skill still installed")
	}
}

func TestReconcileNeverOverwritesForeignFiles(t *testing.T) {
	ctx := context.Background()
	r, home := setup(t)
	mine := filepath.Join(home, ".claude", "skills", "propia", "SKILL.md")
	if err := os.MkdirAll(filepath.Dir(mine), 0o755); err != nil {
		t.Fatal(err)
	}
	writeText(t, mine, "escrita a mano")
	own := saveSkill(t, r, data.Skill{Name: "propia", BodyMD: "de Dory"})
	reconcile(t, r)
	if read(t, mine) != "escrita a mano" {
		t.Fatal("foreign file overwritten")
	}
	if got := stateOf(t, r, own.ID); got != "conflict" {
		t.Fatalf("state %s", got)
	}

	// A manual edit of a file Dory wrote is drift: kept and reported.
	s := saveSkill(t, r, data.Skill{Name: "otra", BodyMD: "v1"})
	reconcile(t, r)
	path := filepath.Join(home, ".codex", "skills", "otra", "SKILL.md")
	writeText(t, path, "editada")
	s.BodyMD = "v2"
	saveSkill(t, r, s)
	reconcile(t, r)
	if read(t, path) != "editada" {
		t.Fatal("drifted file overwritten")
	}
	if _, err := Save(ctx, r.Store, data.Skill{Name: "Mal Nombre"}); err == nil {
		t.Fatal("bad name accepted")
	}
}
