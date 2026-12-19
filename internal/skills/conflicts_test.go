package skills

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/data"
)

func stateOf(t *testing.T, r *Reconciler, id string) string {
	t.Helper()
	st, err := r.Store.SkillStates().List(context.Background(), data.Filter{Fields: map[string]any{"skill_id": id, "node_id": r.Node}})
	if err != nil || len(st) != 1 {
		t.Fatalf("state of %s: %+v %v", id, st, err)
	}
	return st[0].Status
}

func TestRestoreForeignFileAndLink(t *testing.T) {
	ctx := context.Background()
	r, home := setup(t)
	s := saveSkill(t, r, data.Skill{Name: "propia", Description: "d", BodyMD: "de Dory"})
	claude := filepath.Join(home, ".claude", "skills", "propia")
	if err := os.MkdirAll(claude, 0o755); err != nil {
		t.Fatal(err)
	}
	writeText(t, filepath.Join(claude, "SKILL.md"), "a mano")
	// Codex links the folder to another repository.
	elsewhere := filepath.Join(home, "repo", "propia")
	if err := os.MkdirAll(elsewhere, 0o755); err != nil {
		t.Fatal(err)
	}
	writeText(t, filepath.Join(elsewhere, "SKILL.md"), "del repo")
	codex := filepath.Join(home, ".codex", "skills", "propia")
	if err := os.MkdirAll(filepath.Dir(codex), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere, codex); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r)
	if got := stateOf(t, r, s.ID); got != "conflict" {
		t.Fatalf("state %s", got)
	}
	conflicts, err := r.Conflicts(ctx, s.ID)
	if err != nil {
		t.Fatal(err)
	}
	kinds := map[string]string{}
	for _, c := range conflicts {
		kinds[c.Harness] = c.Kind
	}
	if kinds["claude"] != "foreign" || kinds["codex"] != "link" {
		t.Fatalf("conflicts %+v", conflicts)
	}
	backup, err := r.Resolve(ctx, s.ID, "restore", "")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(read(t, filepath.Join(claude, "SKILL.md")), "de Dory") || !strings.Contains(read(t, filepath.Join(codex, "SKILL.md")), "de Dory") {
		t.Fatal("catalog version not installed")
	}
	if read(t, filepath.Join(backup, "claude", "propia", "SKILL.md")) != "a mano" || !strings.Contains(read(t, filepath.Join(backup, "codex", "propia.link")), elsewhere) {
		t.Fatal("backup missing")
	}
	if read(t, filepath.Join(elsewhere, "SKILL.md")) != "del repo" {
		t.Fatal("link target touched")
	}
	if got := stateOf(t, r, s.ID); got != "synced" {
		t.Fatalf("state after restore %s", got)
	}
}

func TestAdoptHandEdit(t *testing.T) {
	ctx := context.Background()
	r, home := setup(t)
	s := saveSkill(t, r, data.Skill{Name: "propia", Description: "d", BodyMD: "de Dory"})
	reconcile(t, r)
	path := filepath.Join(home, ".claude", "skills", "propia", "SKILL.md")
	writeText(t, path, "---\nname: propia\ndescription: nueva\n---\n\nmejorada\n")
	writeText(t, filepath.Join(filepath.Dir(path), "extra.md"), "anexo")
	reconcile(t, r)
	if _, err := r.Resolve(ctx, s.ID, "adopt", "claude"); err != nil {
		t.Fatal(err)
	}
	s = getSkill(t, r, s.ID)
	if s.BodyMD != "mejorada" || s.Description != "nueva" || s.Files["extra.md"] != "anexo" {
		t.Fatalf("catalog %+v", s)
	}
	if !strings.Contains(read(t, filepath.Join(home, ".codex", "skills", "propia", "SKILL.md")), "mejorada") || stateOf(t, r, s.ID) != "synced" {
		t.Fatal("adopted version not installed everywhere")
	}
}

func TestAdoptSystemSkillMakesFork(t *testing.T) {
	ctx := context.Background()
	r, home := setup(t)
	claude := filepath.Join(home, ".claude", "skills", "dory-workflow")
	if err := os.MkdirAll(claude, 0o755); err != nil {
		t.Fatal(err)
	}
	writeText(t, filepath.Join(claude, "SKILL.md"), "---\nname: dory-workflow\ndescription: \"mi flujo\"\n---\nmío")
	reconcile(t, r)
	id := SystemPrefix + "dory-workflow"
	if _, err := r.Resolve(ctx, id, "adopt", "claude"); err != nil {
		t.Fatal(err)
	}
	sys := getSkill(t, r, id)
	forks, err := r.Store.Skills().List(ctx, data.Filter{Fields: map[string]any{"forked_from": id}})
	if err != nil {
		t.Fatal(err)
	}
	if sys.DisabledAt == nil || len(forks) != 1 || forks[0].BodyMD != "mío" {
		t.Fatalf("system %+v forks %+v", sys, forks)
	}
	if _, err := os.Stat(claude); !os.IsNotExist(err) {
		t.Fatal("foreign copy left next to the fork")
	}
	if read(t, filepath.Join(home, ".claude", "skills", "dory-workflow-custom", "SKILL.md")) == "" {
		t.Fatal("fork not installed")
	}
}

func TestEditedCopyOfUnwantedSkillIsAConflict(t *testing.T) {
	ctx := context.Background()
	r, home := setup(t)
	s := saveSkill(t, r, data.Skill{Name: "propia", Description: "d", BodyMD: "de Dory"})
	reconcile(t, r)
	path := filepath.Join(home, ".claude", "skills", "propia", "SKILL.md")
	writeText(t, path, "tocada")
	// Disabled while that node ran an older binary: the edit must not vanish
	// from view.
	if _, err := SetEnabled(ctx, r.Store, s.ID, false); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r)
	if read(t, path) != "tocada" || stateOf(t, r, s.ID) != "conflict" {
		t.Fatalf("edited copy: %q, state %s", read(t, path), stateOf(t, r, s.ID))
	}
	reconcile(t, r) // Still reported on the next pass.
	conflicts, err := r.Conflicts(ctx, s.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(conflicts) != 1 || !conflicts[0].Orphan || conflicts[0].Harness != "claude" {
		t.Fatalf("conflicts %+v", conflicts)
	}
	if _, err := r.Resolve(ctx, s.ID, "adopt", "claude"); err == nil {
		t.Fatal("adopted the copy of a disabled skill")
	}
	backup, err := r.Resolve(ctx, s.ID, "restore", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) || read(t, filepath.Join(backup, "claude", "propia", "SKILL.md")) != "tocada" {
		t.Fatal("copy not moved to the backup")
	}
	if stateOf(t, r, s.ID) != "removed" {
		t.Fatalf("state %s", stateOf(t, r, s.ID))
	}
}
