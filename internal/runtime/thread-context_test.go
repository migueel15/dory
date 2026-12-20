package runtime

import (
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/data"
)

func TestThreadContext(t *testing.T) {
	ctx := t.Context()
	m, store := manager(t)
	p, _ := store.Projects().Create(ctx, data.Project{Slug: "dory", Name: "Dory"})
	if _, err := store.Repositories().Upsert(ctx, data.Repository{ProjectID: p.ID, RemoteURL: "https://github.com/x/dory.git", DefaultBranch: "main"}); err != nil {
		t.Fatal(err)
	}
	issue := int64(7)
	task, _ := store.Tasks().Create(ctx, data.Task{ProjectID: &p.ID, Title: "Ficha", Stage: "inbox", IssueNumber: &issue})
	thread := data.Thread{ID: "th", ProjectID: &p.ID, TaskID: &task.ID, Branch: "feat/7-ficha"}

	static := m.staticThreadContext(ctx, thread, "/w")
	for _, want := range []string{"Thread th", "Folder /w", "Project dory", "x/dory.git", "default branch main"} {
		if !strings.Contains(static, want) {
			t.Fatalf("missing %q in static %q", want, static)
		}
	}
	for _, unwanted := range []string{"Branch", "Task ", "feat/7-ficha", "issue #7"} {
		if strings.Contains(static, unwanted) {
			t.Fatalf("static context must not include %q: %q", unwanted, static)
		}
	}

	dynamic := m.dynamicThreadContext(ctx, thread, "/w")
	for _, want := range []string{"Branch feat/7-ficha", "Task " + task.ID, "issue #7"} {
		if !strings.Contains(dynamic, want) {
			t.Fatalf("missing %q in dynamic %q", want, dynamic)
		}
	}

	doc, _ := store.Artifacts().Create(ctx, data.Artifact{Title: "Notas"})
	if _, err := store.ArtifactLinks().Upsert(ctx, data.ArtifactLink{ArtifactID: doc.ID, ThreadID: "th"}); err != nil {
		t.Fatal(err)
	}
	if got := m.dynamicThreadContext(ctx, data.Thread{ID: "th"}, ""); !strings.Contains(got, "Artifact "+doc.ID+" (document): Notas") {
		t.Fatalf("missing artifact in %q", got)
	}
	if got := m.dynamicThreadContext(ctx, data.Thread{ID: "th", ProjectID: &p.ID}, ""); !strings.Contains(got, "No task linked") {
		t.Fatalf("thread without task: %q", got)
	}
}
