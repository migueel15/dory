package runtime

import (
	"os"
	"path/filepath"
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
	got := buildInstructions("claude", "opus", []string{"remember", "recall", "artifact_read"}, false, true, true, "")
	if !strings.Contains(got, chatHeader) {
		t.Fatalf("missing chat header: %q", got)
	}
	if !strings.Contains(got, chatPersona) {
		t.Fatalf("missing chat persona: %q", got)
	}
	if strings.Contains(got, "its tasks") {
		t.Fatalf("a chat head must not talk about tasks: %q", got)
	}
	if !strings.Contains(got, "recall by text, without project") {
		t.Fatalf("chat memories must be global: %q", got)
	}
	if strings.Contains(got, "and project") {
		t.Fatalf("chat memories must not mention a project: %q", got)
	}
	if strings.Contains(got, "## User instructions") {
		t.Fatalf("no user instructions were configured: %q", got)
	}
	withUser := buildInstructions("claude", "opus", []string{"remember", "recall"}, false, true, true, "  Be brief.  ")
	if !strings.Contains(withUser, "## User instructions\nBe brief.") {
		t.Fatalf("missing the user's general instructions: %q", withUser)
	}
	if code := buildInstructions("claude", "opus", []string{"remember", "recall"}, false, false, false, ""); strings.Contains(code, chatHeader) {
		t.Fatal("a code thread must not claim to be a chat")
	}
	if code := buildInstructions("claude", "opus", nil, false, false, false, "Be brief."); strings.Contains(code, "## User instructions") {
		t.Fatal("code threads do not receive the chat instructions")
	}
}

func TestChatDir(t *testing.T) {
	dataDir := t.TempDir()
	dir, err := chatDir(dataDir, "chat-1")
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(dataDir, "chats", "chat-1"); dir != want {
		t.Fatalf("chat dir = %q, want %q", dir, want)
	}
	st, err := os.Stat(dir)
	if err != nil || !st.IsDir() {
		t.Fatalf("chat dir was not created: %v", err)
	}
	if perm := st.Mode().Perm(); perm != 0o700 {
		t.Fatalf("chat dir permissions = %o, want 700", perm)
	}
	if _, err := chatDir(dataDir, "chat-1"); err != nil {
		t.Fatalf("an existing chat dir must be reused: %v", err)
	}
}

func TestChatThreadContext(t *testing.T) {
	ctx := t.Context()
	m, store := manager(t)
	p, _ := store.Projects().Create(ctx, data.Project{Slug: "dory", Name: "Dory"})
	issue := int64(7)
	task, _ := store.Tasks().Create(ctx, data.Task{ProjectID: &p.ID, Title: "Ficha", Stage: "inbox", IssueNumber: &issue})
	doc, _ := store.Artifacts().Create(ctx, data.Artifact{Title: "Notas"})
	if _, err := store.ArtifactLinks().Upsert(ctx, data.ArtifactLink{ArtifactID: doc.ID, ThreadID: "chat"}); err != nil {
		t.Fatal(err)
	}
	thread := data.Thread{ID: "chat", Mode: string(threadmode.Chat), ProjectID: &p.ID, TaskID: &task.ID, Branch: "feat/7-ficha"}
	static := m.staticThreadContext(ctx, thread, "/w")
	dynamic := m.dynamicThreadContext(ctx, thread, "/w")
	got := static + "\n" + dynamic
	if !strings.Contains(got, "Chat mode: general conversation.") {
		t.Fatalf("missing chat line: %q", got)
	}
	if !strings.Contains(got, "Artifact "+doc.ID+" (document): Notas") {
		t.Fatalf("missing linked artifact: %q", got)
	}
	for _, unwanted := range []string{"Folder", "branch", "Branch", "Project", "Repository", "Task "} {
		if strings.Contains(got, unwanted) {
			t.Fatalf("chat context must not include %q: %q", unwanted, got)
		}
	}
}
