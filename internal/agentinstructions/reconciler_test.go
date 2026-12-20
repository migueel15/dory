package agentinstructions

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
)

func setup(t *testing.T) (*Reconciler, *Store, string) {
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
	store := New(data.New(db, log))
	home := filepath.Join(dir, "home")
	paths := map[string]string{
		"claude": filepath.Join(home, ".claude", "CLAUDE.md"),
		"codex":  filepath.Join(home, ".codex", "AGENTS.md"),
	}
	r := &Reconciler{
		Store: store, Node: log.Node(), State: nodestate.New(db), DataDir: dir,
		Targets:   func() map[string]string { return paths },
		Installed: func(context.Context) []string { return []string{"claude", "codex"} },
	}
	return r, store, home
}

func read(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return string(raw)
}

func statusOf(t *testing.T, r *Reconciler, harness string) State {
	t.Helper()
	states, err := r.States(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, st := range states {
		if st.Harness == harness {
			return st
		}
	}
	t.Fatalf("no state for %s", harness)
	return State{}
}

func TestReconcileInstallsGeneralAndCode(t *testing.T) {
	ctx := context.Background()
	r, store, home := setup(t)
	if _, err := store.Save(ctx, General, "Sé breve.", 0); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Save(ctx, Code, "Usa tests.", 0); err != nil {
		t.Fatal(err)
	}
	if err := r.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{
		filepath.Join(home, ".claude", "CLAUDE.md"),
		filepath.Join(home, ".codex", "AGENTS.md"),
	} {
		got := read(t, path)
		if !strings.Contains(got, Header) || !strings.Contains(got, "Sé breve.") || !strings.Contains(got, "Usa tests.") {
			t.Fatalf("%s: %q", path, got)
		}
	}
	if st := statusOf(t, r, "claude"); st.Status != StatusOK || st.Kind != "" {
		t.Fatalf("claude state %+v", st)
	}
	// A later change rewrites the managed copies.
	if _, err := store.Save(ctx, General, "Sé aún más breve.", 1); err != nil {
		t.Fatal(err)
	}
	if err := r.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(read(t, filepath.Join(home, ".claude", "CLAUDE.md")), "Sé aún más breve.") {
		t.Fatal("the update was not written")
	}
}

func TestReconcileDeduplicatesSharedInstructionLines(t *testing.T) {
	ctx := context.Background()
	r, store, home := setup(t)
	if _, err := store.Save(ctx, General, "## Reglas\n\n- Usa tests.\n- Sé breve.", 0); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Save(ctx, Code, "## Reglas\n\n- Usa tests.\n- Revisa el diff.", 0); err != nil {
		t.Fatal(err)
	}
	if err := r.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	got := read(t, filepath.Join(home, ".claude", "CLAUDE.md"))
	if strings.Count(got, "- Usa tests.") != 1 {
		t.Fatalf("shared lines were installed more than once:\n%s", got)
	}
	if strings.Count(got, "## Reglas") != 2 {
		t.Fatalf("repeated headings must be kept in both documents:\n%s", got)
	}
	if !strings.Contains(got, "- Sé breve.") || !strings.Contains(got, "- Revisa el diff.") {
		t.Fatalf("unique lines were lost:\n%s", got)
	}
}

func TestRenderPreservesRepeatedMarkdownWithinDocument(t *testing.T) {
	docs := Docs{
		General: Doc{BodyMD: "## Notas\n\n- Repite.\n- Misma viñeta.\n- Misma viñeta.\n\n| A | B |\n|---|---|\n\n---"},
		Code:    Doc{BodyMD: "## Notas\n\n- Repite.\n- Otra.\n\n| C | D |\n|---|---|\n\n---"},
	}
	got := render(docs)
	if strings.Count(got, "## Notas") != 2 {
		t.Fatalf("repeated headings between documents must be preserved:\n%s", got)
	}
	if strings.Count(got, "|---|---|") != 2 {
		t.Fatalf("repeated table separators must be preserved:\n%s", got)
	}
	if strings.Count(got, "\n---\n") != 2 {
		t.Fatalf("repeated horizontal rules must be preserved:\n%s", got)
	}
	if strings.Count(got, "- Misma viñeta.") != 2 {
		t.Fatalf("repeated bullets inside one document must be preserved:\n%s", got)
	}
	if strings.Count(got, "- Repite.") != 1 || strings.Count(got, "- Otra.") != 1 {
		t.Fatalf("code lines shared with general must be deduplicated once, others kept:\n%s", got)
	}
}

func TestForeignFileAndLinkNeedRestore(t *testing.T) {
	ctx := context.Background()
	r, store, home := setup(t)
	if _, err := store.Save(ctx, General, "De Dory.", 0); err != nil {
		t.Fatal(err)
	}
	claude := filepath.Join(home, ".claude", "CLAUDE.md")
	if err := os.MkdirAll(filepath.Dir(claude), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(claude, []byte("a mano"), 0o644); err != nil {
		t.Fatal(err)
	}
	elsewhere := filepath.Join(home, "repo", "AGENTS.md")
	if err := os.MkdirAll(filepath.Dir(elsewhere), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(elsewhere, []byte("del repo"), 0o644); err != nil {
		t.Fatal(err)
	}
	codex := filepath.Join(home, ".codex", "AGENTS.md")
	if err := os.MkdirAll(filepath.Dir(codex), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere, codex); err != nil {
		t.Fatal(err)
	}
	if err := r.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if st := statusOf(t, r, "claude"); st.Status != StatusConflict || st.Kind != "foreign" || st.NodeContent != "a mano" {
		t.Fatalf("claude state %+v", st)
	}
	if st := statusOf(t, r, "codex"); st.Status != StatusConflict || st.Kind != "link" || st.NodeContent != "del repo" {
		t.Fatalf("codex state %+v", st)
	}
	if read(t, claude) != "a mano" || read(t, elsewhere) != "del repo" {
		t.Fatal("Dory overwrote a foreign file or link")
	}

	backup, err := r.Resolve(ctx, "claude", "restore", "")
	if err != nil || !strings.Contains(backup, "instruction-backups") {
		t.Fatalf("restore claude: %q %v", backup, err)
	}
	if got := read(t, claude); !strings.Contains(got, "De Dory.") || read(t, filepath.Join(backup, "CLAUDE.md")) != "a mano" {
		t.Fatalf("claude not restored: %q backup %q", got, read(t, filepath.Join(backup, "CLAUDE.md")))
	}
	// Restoring the link removes the link only; its target stays intact.
	backup, err = r.Resolve(ctx, "codex", "restore", "")
	if err != nil {
		t.Fatal(err)
	}
	if data, err := os.Readlink(codex); err == nil {
		t.Fatalf("the link still exists: %s", data)
	}
	if !strings.Contains(read(t, codex), "De Dory.") || read(t, elsewhere) != "del repo" {
		t.Fatal("restore wrote through the link or lost its target")
	}
	if read(t, filepath.Join(backup, "AGENTS.md.link")) != elsewhere+"\n" {
		t.Fatal("the link was not recorded in the backup")
	}
	if st := statusOf(t, r, "codex"); st.Status != StatusOK {
		t.Fatalf("codex state after restore %+v", st)
	}
}

func TestEditedCopyNeedsRestore(t *testing.T) {
	ctx := context.Background()
	r, store, home := setup(t)
	if _, err := store.Save(ctx, General, "De Dory.", 0); err != nil {
		t.Fatal(err)
	}
	if err := r.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, ".claude", "CLAUDE.md")
	if err := os.WriteFile(path, []byte("editado a mano"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := r.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if st := statusOf(t, r, "claude"); st.Status != StatusConflict || st.Kind != "edited" || st.NodeContent != "editado a mano" {
		t.Fatalf("state %+v", st)
	}
	if read(t, path) != "editado a mano" {
		t.Fatal("an edited copy was overwritten")
	}
	if _, err := r.Resolve(ctx, "claude", "restore", ""); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(read(t, path), "De Dory.") || statusOf(t, r, "claude").Status != StatusOK {
		t.Fatal("edited copy not restored")
	}
}

func TestAdoptTakesNodeContent(t *testing.T) {
	ctx := context.Background()
	r, store, home := setup(t)
	path := filepath.Join(home, ".claude", "CLAUDE.md")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	body := "## Mis reglas\n\n- Una regla."
	if err := os.WriteFile(path, []byte(Header+"\n\n"+body), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := r.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if st := statusOf(t, r, "claude"); st.Status != StatusAbsent || st.NodeContent == "" {
		t.Fatalf("state before adopt %+v", st)
	}
	if _, err := r.Resolve(ctx, "claude", "adopt", General); err != nil {
		t.Fatal(err)
	}
	docs, err := store.Get(ctx)
	if err != nil || docs.General.BodyMD != body || docs.General.Version != 1 {
		t.Fatalf("adopted docs %+v %v", docs, err)
	}
	for _, p := range []string{path, filepath.Join(home, ".codex", "AGENTS.md")} {
		got := read(t, p)
		if strings.Count(got, Header) != 1 || !strings.Contains(got, body) {
			t.Fatalf("%s after adopt: %q", p, got)
		}
	}
}

func TestEmptyDocsInstallNothingAndLeaveForeignFiles(t *testing.T) {
	ctx := context.Background()
	r, store, home := setup(t)
	codex := filepath.Join(home, ".codex", "AGENTS.md")
	if err := os.MkdirAll(filepath.Dir(codex), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(codex, []byte("ajeno"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := r.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if read(t, codex) != "ajeno" {
		t.Fatal("a foreign file was touched with empty documents")
	}
	if st := statusOf(t, r, "codex"); st.Status != StatusAbsent {
		t.Fatalf("state %+v", st)
	}

	// A file Dory wrote goes away when both documents are emptied.
	if _, err := store.Save(ctx, General, "De Dory.", 0); err != nil {
		t.Fatal(err)
	}
	if err := r.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	claude := filepath.Join(home, ".claude", "CLAUDE.md")
	if read(t, claude) == "" {
		t.Fatal("the file was not installed")
	}
	if _, err := store.Save(ctx, General, "", 1); err != nil {
		t.Fatal(err)
	}
	if err := r.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(claude); !os.IsNotExist(err) {
		t.Fatal("Dory's file was not removed when the documents were emptied")
	}
	if read(t, codex) != "ajeno" {
		t.Fatal("the foreign file was touched")
	}
}
