package runtime

import (
	"strings"
	"testing"
)

func TestBuildInstructionsDorySearch(t *testing.T) {
	tools := []string{"get_task", "save_task", "subagent_spawn", "subagent_status", "subagent_cancel"}
	got := buildInstructions("codex", "gpt-5", tools, false, true, false, "")
	want := "Dory loads only its core tools. Find any other Dory tool with `tool_search` (words or `select:name1,name2`) and run it with `tool_call` {name, arguments}."
	if !strings.Contains(got, want) {
		t.Fatalf("expected the deferred search guidance, got:\n%s", got)
	}
	if strings.Contains(got, "ToolSearch") {
		t.Fatalf("Dory search guidance is not the native ToolSearch hint:\n%s", got)
	}
	if !strings.Contains(got, "## Subagents") {
		t.Fatalf("existing sections must stay:\n%s", got)
	}
	if plain := buildInstructions("codex", "gpt-5", tools, false, false, false, ""); strings.Contains(plain, "tool_search") {
		t.Fatalf("search guidance is only for the deferred exposure:\n%s", plain)
	}
}

func TestBuildInstructionsVisualsAndHTML(t *testing.T) {
	t.Run("includes visuals section even without tools", func(t *testing.T) {
		got := buildInstructions("codex", "gpt-5", nil, false, false, false, "")
		if !strings.Contains(got, "## Visuals in replies") {
			t.Fatalf("expected visuals section in instructions, got:\n%s", got)
		}
		if !strings.Contains(got, "```mermaid") || !strings.Contains(got, "```vega-lite") {
			t.Fatalf("expected mermaid and vega-lite guidance in instructions, got:\n%s", got)
		}
		if strings.Contains(got, "## HTML in the chat") {
			t.Fatalf("did not expect HTML section without html tools, got:\n%s", got)
		}
	})

	t.Run("scopes HTML section when html tools are available", func(t *testing.T) {
		got := buildInstructions("claude", "claude-sonnet", []string{"html_preview", "render_html"}, true, false, false, "")
		if !strings.Contains(got, "## Visuals in replies") {
			t.Fatalf("expected visuals section in instructions, got:\n%s", got)
		}
		if !strings.Contains(got, "## HTML in the chat") {
			t.Fatalf("expected HTML section in instructions, got:\n%s", got)
		}
		if !strings.Contains(got, "For mockups or interactive pages that mermaid or vega-lite blocks cannot express") {
			t.Fatalf("expected scoped HTML guidance, got:\n%s", got)
		}
	})
}
