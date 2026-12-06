package runtime

import (
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/domain/threadmode"
)

func TestTurnToolsFollowMode(t *testing.T) {
	if got := turnTools(string(threadmode.Code)); got.NoShell || got.NoEdit {
		t.Fatalf("code turns keep every tool: %+v", got)
	}
	if got := turnTools(string(threadmode.Chat)); !got.NoShell || !got.NoEdit {
		t.Fatalf("chat turns refuse shell and edits: %+v", got)
	}
	if got := turnTools(""); got.NoShell || got.NoEdit {
		t.Fatalf("an empty mode behaves as code: %+v", got)
	}
}

func TestChatInstructions(t *testing.T) {
	got := buildInstructions("claude", "opus", []string{"remember", "recall", "artifact_read"}, false, true)
	if !strings.Contains(got, chatHeader) {
		t.Fatalf("missing chat header: %q", got)
	}
	if !strings.Contains(got, "recall by text, without project") {
		t.Fatalf("chat memories must be global: %q", got)
	}
	if strings.Contains(got, "and project") {
		t.Fatalf("chat memories must not mention a project: %q", got)
	}
	if code := buildInstructions("claude", "opus", []string{"remember", "recall"}, false, false); strings.Contains(code, chatHeader) {
		t.Fatal("a code thread must not claim to be a chat")
	}
}

func TestChatThreadContext(t *testing.T) {
	ctx := t.Context()
	m, store := manager(t, 0)
	p, _ := store.Projects().Create(ctx, data.Project{Slug: "dory", Name: "Dory"})
	issue := int64(7)
	task, _ := store.Tasks().Create(ctx, data.Task{ProjectID: &p.ID, Title: "Ficha", Stage: "inbox", IssueNumber: &issue})
	doc, _ := store.Artifacts().Create(ctx, data.Artifact{Title: "Notas"})
	if _, err := store.ArtifactLinks().Upsert(ctx, data.ArtifactLink{ArtifactID: doc.ID, ThreadID: "chat"}); err != nil {
		t.Fatal(err)
	}
	got := m.threadContext(ctx, data.Thread{ID: "chat", Mode: string(threadmode.Chat), ProjectID: &p.ID, TaskID: &task.ID, Branch: "feat/7-ficha"}, "/w")
	if !strings.Contains(got, "Chat mode: general conversation.") {
		t.Fatalf("missing chat line: %q", got)
	}
	if !strings.Contains(got, "Artifact "+doc.ID+" (document): Notas") {
		t.Fatalf("missing linked artifact: %q", got)
	}
	for _, unwanted := range []string{"Folder", "branch", "Project", "Repository", "Task "} {
		if strings.Contains(got, unwanted) {
			t.Fatalf("chat context must not include %q: %q", unwanted, got)
		}
	}
}
