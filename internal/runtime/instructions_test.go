package runtime

import (
	"strings"
	"testing"
)

func TestBuildInstructionsVisualsAndHTML(t *testing.T) {
	t.Run("includes visuals section even without tools", func(t *testing.T) {
		got := buildInstructions("codex", "gpt-5", nil, false, false)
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
		got := buildInstructions("claude", "claude-sonnet", []string{"html_preview", "render_html"}, true, false)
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
