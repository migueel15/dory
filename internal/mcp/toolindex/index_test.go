package toolindex

import (
	"encoding/json"
	"fmt"
	"sync"
	"testing"
)

func schema(props ...string) json.RawMessage {
	properties := make(map[string]json.RawMessage, len(props))
	for _, p := range props {
		properties[p] = json.RawMessage(`{"type":"string"}`)
	}
	raw, err := json.Marshal(map[string]any{
		"type":       "object",
		"properties": properties,
	})
	if err != nil {
		panic(err)
	}
	return raw
}

func fixture() []Entry {
	return []Entry{
		{
			Name:        "create_task",
			Source:      "dory",
			Group:       "tasks",
			Description: "Create a new task in a project",
			InputSchema: schema("title", "project_id", "priority"),
			Scopes:      ScopeAll,
			Core:        true,
		},
		{
			Name:        "list_tasks",
			Source:      "dory",
			Group:       "tasks",
			Description: "List tasks with filters",
			InputSchema: schema("status", "project_id"),
			Scopes:      ScopeAll,
		},
		{
			Name:        "get_task",
			Source:      "dory",
			Group:       "tasks",
			Description: "Get a task by id",
			InputSchema: schema("id"),
			Scopes:      ScopeAll,
		},
		{
			Name:        "open_browser",
			Source:      "dory",
			Group:       "browser",
			Description: "Open a URL in the browser",
			InputSchema: schema("url"),
			Scopes:      ScopeAll,
		},
		{
			Name:        "click",
			Source:      "dory",
			Group:       "browser",
			Description: "Click an element on the page",
			InputSchema: schema("selector"),
			Scopes:      ScopeAll,
		},
		{
			Name:        "run_terminal",
			Source:      "dory",
			Group:       "terminal",
			Description: "Run a command in the terminal",
			InputSchema: schema("command"),
			Scopes:      ScopeCode,
		},
		{
			Name:        "send_message",
			Source:      "dory",
			Group:       "messages",
			Description: "Send a message in the chat",
			InputSchema: schema("thread_id", "body"),
			Scopes:      ScopeChat,
		},
		{
			Name:        "list_notes",
			Source:      "connector-a",
			Group:       "notes",
			Description: "List personal notes",
			InputSchema: schema("query"),
			Scopes:      ScopeAll,
		},
	}
}

func newFixtureIndex() *Index {
	return New(fixture())
}

func hitNames(hits []Hit) []string {
	names := make([]string, len(hits))
	for i, h := range hits {
		names[i] = h.Name
	}
	return names
}

func entryNames(entries []Entry) []string {
	names := make([]string, len(entries))
	for i, e := range entries {
		names[i] = e.Name
	}
	return names
}

func contains(names []string, want string) bool {
	for _, n := range names {
		if n == want {
			return true
		}
	}
	return false
}

func TestScopeAllows(t *testing.T) {
	tests := []struct {
		name  string
		scope Scope
		mode  Mode
		want  bool
	}{
		{"code scope with code", ScopeCode, ModeCode, true},
		{"code scope with empty", ScopeCode, "", true},
		{"code scope with chat", ScopeCode, ModeChat, false},
		{"chat scope with chat", ScopeChat, ModeChat, true},
		{"chat scope with code", ScopeChat, ModeCode, false},
		{"chat scope with empty", ScopeChat, "", false},
		{"all with code", ScopeAll, ModeCode, true},
		{"all with chat", ScopeAll, ModeChat, true},
		{"all with empty", ScopeAll, "", true},
		{"zero with code", Scope(0), ModeCode, false},
		{"zero with chat", Scope(0), ModeChat, false},
		{"zero with empty", Scope(0), "", false},
		{"unknown mode", ScopeAll, Mode("other"), false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := tt.scope.Allows(tt.mode); got != tt.want {
				t.Fatalf("Scope(%d).Allows(%q) = %v, want %v", tt.scope, tt.mode, got, tt.want)
			}
		})
	}
}

func TestVisible(t *testing.T) {
	ix := newFixtureIndex()

	code := entryNames(ix.Visible(Filter{}))
	for _, want := range []string{"create_task", "list_tasks", "get_task", "open_browser", "click", "run_terminal", "list_notes"} {
		if !contains(code, want) {
			t.Errorf("code mode is missing %q: %v", want, code)
		}
	}
	if contains(code, "send_message") {
		t.Errorf("code mode should hide chat-only tools: %v", code)
	}

	chat := entryNames(ix.Visible(Filter{Mode: ModeChat}))
	for _, want := range []string{"create_task", "open_browser", "send_message", "list_notes"} {
		if !contains(chat, want) {
			t.Errorf("chat mode is missing %q: %v", want, chat)
		}
	}
	if contains(chat, "run_terminal") {
		t.Errorf("chat mode should hide code-only tools: %v", chat)
	}

	filtered := ix.Visible(Filter{Mode: ModeCode, Allow: func(e Entry) bool {
		return e.Group == "tasks"
	}})
	if got, want := len(filtered), 3; got != want {
		t.Fatalf("allow filter returned %d entries, want %d: %v", got, want, entryNames(filtered))
	}
	for _, e := range filtered {
		if e.Group != "tasks" {
			t.Errorf("allow filter leaked group %q", e.Group)
		}
	}
}

func TestLookup(t *testing.T) {
	ix := newFixtureIndex()

	entry, ok := ix.Lookup("get_task", Filter{})
	if !ok || entry.Name != "get_task" || entry.Group != "tasks" {
		t.Fatalf("Lookup(get_task) = %+v, %v", entry, ok)
	}

	if _, ok := ix.Lookup("run_terminal", Filter{Mode: ModeChat}); ok {
		t.Errorf("chat mode should not look up code-only tools")
	}
	if _, ok := ix.Lookup("missing", Filter{}); ok {
		t.Errorf("unknown tool should not be found")
	}
	if _, ok := ix.Lookup("get_task", Filter{Allow: func(Entry) bool { return false }}); ok {
		t.Errorf("allow filter should hide a known tool")
	}
}

func TestSearchLexical(t *testing.T) {
	ix := newFixtureIndex()

	t.Run("name and group match", func(t *testing.T) {
		hits := ix.Search("task", Filter{Mode: ModeCode}, 0)
		names := hitNames(hits)
		for _, want := range []string{"create_task", "get_task", "list_tasks"} {
			if !contains(names, want) {
				t.Errorf("search task is missing %q: %v", want, names)
			}
		}
		if contains(names, "open_browser") {
			t.Errorf("search task matched an unrelated tool: %v", names)
		}
	})

	t.Run("exact name wins", func(t *testing.T) {
		hits := ix.Search("get_task", Filter{Mode: ModeCode}, 0)
		if len(hits) == 0 || hits[0].Name != "get_task" {
			t.Fatalf("exact name should rank first, got %v", hitNames(hits))
		}
	})

	t.Run("schema property match", func(t *testing.T) {
		hits := ix.Search("priority", Filter{Mode: ModeCode}, 0)
		if len(hits) == 0 || hits[0].Name != "create_task" {
			t.Fatalf("schema property should match create_task, got %v", hitNames(hits))
		}
	})

	t.Run("schema property token from select-like name", func(t *testing.T) {
		hits := ix.Search("thread", Filter{Mode: ModeChat}, 0)
		if len(hits) == 0 || hits[0].Name != "send_message" {
			t.Fatalf("thread_id property should match send_message, got %v", hitNames(hits))
		}
	})

	t.Run("respects visibility", func(t *testing.T) {
		hits := ix.Search("terminal", Filter{Mode: ModeChat}, 0)
		for _, h := range hits {
			if h.Name == "run_terminal" {
				t.Fatalf("chat search returned a code-only tool: %v", hitNames(hits))
			}
		}
	})

	t.Run("no match", func(t *testing.T) {
		if hits := ix.Search("zzzzzz", Filter{}, 0); len(hits) != 0 {
			t.Fatalf("expected no hits, got %v", hitNames(hits))
		}
	})

	t.Run("empty query", func(t *testing.T) {
		if hits := ix.Search("   ", Filter{}, 0); len(hits) != 0 {
			t.Fatalf("expected no hits for empty query, got %v", hitNames(hits))
		}
	})

	t.Run("limit", func(t *testing.T) {
		hits := ix.Search("task", Filter{}, 2)
		if len(hits) != 2 {
			t.Fatalf("expected 2 hits, got %d: %v", len(hits), hitNames(hits))
		}
	})

	t.Run("stable order by score then name", func(t *testing.T) {
		tie := New([]Entry{
			{Name: "alpha_two", Group: "g", Scopes: ScopeAll},
			{Name: "alpha_one", Group: "g", Scopes: ScopeAll},
			{Name: "beta", Group: "g", Scopes: ScopeAll},
		})
		hits := tie.Search("alpha", Filter{}, 0)
		names := hitNames(hits)
		if len(names) != 2 || names[0] != "alpha_one" || names[1] != "alpha_two" {
			t.Fatalf("expected alphabetical tie break, got %v", names)
		}
		for i := 1; i < len(hits); i++ {
			if hits[i-1].Score < hits[i].Score {
				t.Fatalf("hits are not ordered by descending score: %v", hits)
			}
		}
	})
}

func TestSearchSelect(t *testing.T) {
	ix := newFixtureIndex()

	t.Run("requested order", func(t *testing.T) {
		hits := ix.Search("select: list_tasks, create_task ", Filter{Mode: ModeCode}, 0)
		got := hitNames(hits)
		want := []string{"list_tasks", "create_task"}
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("select order = %v, want %v", got, want)
		}
		for _, h := range hits {
			if h.Score != 1 {
				t.Errorf("select hit %q score = %v, want 1", h.Name, h.Score)
			}
		}
	})

	t.Run("duplicates and empty names", func(t *testing.T) {
		hits := ix.Search("select: get_task,, get_task ,", Filter{}, 0)
		if got, want := hitNames(hits), []string{"get_task"}; fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("select duplicates = %v, want %v", got, want)
		}
	})

	t.Run("unknown names skipped", func(t *testing.T) {
		hits := ix.Search("select: missing, click", Filter{}, 0)
		if got, want := hitNames(hits), []string{"click"}; fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("select unknown = %v, want %v", got, want)
		}
	})

	t.Run("invisible names skipped", func(t *testing.T) {
		hits := ix.Search("select: run_terminal, send_message", Filter{Mode: ModeChat}, 0)
		if got, want := hitNames(hits), []string{"send_message"}; fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("select invisible = %v, want %v", got, want)
		}
	})

	t.Run("empty selection", func(t *testing.T) {
		if hits := ix.Search("select:  ", Filter{}, 0); len(hits) != 0 {
			t.Fatalf("expected no hits, got %v", hitNames(hits))
		}
	})

	t.Run("limit", func(t *testing.T) {
		hits := ix.Search("select: get_task, list_tasks, create_task", Filter{}, 2)
		if got, want := hitNames(hits), []string{"get_task", "list_tasks"}; fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("select limit = %v, want %v", got, want)
		}
	})
}

func TestGroups(t *testing.T) {
	ix := newFixtureIndex()

	code := ix.Groups(Filter{})
	wantCode := []GroupInfo{
		{Source: "connector-a", Group: "notes", Count: 1},
		{Source: "dory", Group: "browser", Count: 2},
		{Source: "dory", Group: "tasks", Count: 3},
		{Source: "dory", Group: "terminal", Count: 1},
	}
	if fmt.Sprint(code) != fmt.Sprint(wantCode) {
		t.Fatalf("code groups = %+v, want %+v", code, wantCode)
	}

	chat := ix.Groups(Filter{Mode: ModeChat})
	wantChat := []GroupInfo{
		{Source: "connector-a", Group: "notes", Count: 1},
		{Source: "dory", Group: "browser", Count: 2},
		{Source: "dory", Group: "messages", Count: 1},
		{Source: "dory", Group: "tasks", Count: 3},
	}
	if fmt.Sprint(chat) != fmt.Sprint(wantChat) {
		t.Fatalf("chat groups = %+v, want %+v", chat, wantChat)
	}

	if groups := ix.Groups(Filter{Allow: func(Entry) bool { return false }}); len(groups) != 0 {
		t.Fatalf("expected no groups, got %+v", groups)
	}
}

func TestEstimateTokens(t *testing.T) {
	if got := EstimateTokens(nil); got != 0 {
		t.Fatalf("EstimateTokens(nil) = %d, want 0", got)
	}

	one := EstimateTokens([]Entry{{Name: "tool", Description: "does something", InputSchema: schema("a", "b")}})
	if one <= 0 {
		t.Fatalf("EstimateTokens(one) = %d, want > 0", one)
	}

	many := EstimateTokens(fixture())
	if many <= one {
		t.Fatalf("expected fixture estimate %d to exceed single entry %d", many, one)
	}
}

func TestNewCopiesInput(t *testing.T) {
	entries := fixture()
	ix := New(entries)

	entries[0].Name = "renamed"
	entries[0].InputSchema[0] = ' '

	if _, ok := ix.Lookup("create_task", Filter{}); !ok {
		t.Fatalf("mutating the source slice should not affect the index")
	}
	if hits := ix.Search("priority", Filter{}, 1); len(hits) != 1 || hits[0].Name != "create_task" {
		t.Fatalf("mutating the source schema should not affect search, got %v", hitNames(hits))
	}
}

func TestConcurrentReads(t *testing.T) {
	ix := newFixtureIndex()
	filters := []Filter{{}, {Mode: ModeCode}, {Mode: ModeChat}}

	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			f := filters[i%len(filters)]
			for j := 0; j < 100; j++ {
				_ = ix.Visible(f)
				_, _ = ix.Lookup("get_task", f)
				_ = ix.Search("task", f, 5)
				_ = ix.Groups(f)
				_ = EstimateTokens(fixture())
			}
		}(i)
	}
	wg.Wait()
}
