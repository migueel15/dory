package threadmode

import (
	"slices"
	"testing"
)

func TestParse(t *testing.T) {
	for _, tc := range []struct {
		in   string
		want Mode
		ok   bool
	}{
		{"", Code, true},
		{"code", Code, true},
		{"chat", Chat, true},
		{"other", "", false},
		{"Chat", "", false},
	} {
		got, err := Parse(tc.in)
		if (err == nil) != tc.ok || got != tc.want {
			t.Errorf("Parse(%q) = %q, %v; want %q, ok=%v", tc.in, got, err, tc.want, tc.ok)
		}
	}
}

func TestOfFallsBackToCode(t *testing.T) {
	for _, tc := range []struct {
		in   string
		want Mode
	}{
		{"", Code},
		{"code", Code},
		{"chat", Chat},
		{"other", Code},
	} {
		if got := Of(tc.in); got != tc.want {
			t.Errorf("Of(%q) = %q; want %q", tc.in, got, tc.want)
		}
	}
}

func TestProfileFor(t *testing.T) {
	code := ProfileFor(Code)
	if code.Mode != Code || !code.Workspace || !code.Harness.Shell || !code.Harness.Edit {
		t.Fatalf("code profile %+v", code)
	}
	if !slices.Equal(code.Connectors, []ConnectorScope{ConnectorProject}) {
		t.Errorf("code connectors %v", code.Connectors)
	}
	for _, g := range []ToolGroup{Tasks, Pulls, Plans, Artifacts, Memories, Skills, UI, Services, Threads, Terminal, Browser, Devices} {
		if !code.Allows(g) {
			t.Errorf("code does not allow %s", g)
		}
	}

	chat := ProfileFor(Chat)
	if chat.Mode != Chat || chat.Workspace || chat.Harness.Shell || chat.Harness.Edit {
		t.Fatalf("chat profile %+v", chat)
	}
	if !slices.Equal(chat.Connectors, []ConnectorScope{ConnectorPersonal}) {
		t.Errorf("chat connectors %v", chat.Connectors)
	}
	for _, g := range []ToolGroup{Tasks, Pulls, Plans, Services, Terminal, Devices} {
		if chat.Allows(g) {
			t.Errorf("chat allows %s", g)
		}
	}
	for _, g := range []ToolGroup{Artifacts, Memories, UI, Threads, Skills, Browser} {
		if !chat.Allows(g) {
			t.Errorf("chat does not allow %s", g)
		}
	}
}

func TestAllowsUnknownToolGroup(t *testing.T) {
	if ProfileFor(Code).Allows(ToolGroup("unknown")) {
		t.Error("code allows an unknown tool group")
	}
	if ProfileFor(Chat).Allows(ToolGroup("unknown")) {
		t.Error("chat allows an unknown tool group")
	}
}
