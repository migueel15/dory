package runtime

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBuildInstructionsDorySearch(t *testing.T) {
	tools := []string{"get_task", "save_task", "subagent_spawn", "artifact_read", "artifact_edit", "artifact_create"}
	got := buildInstructions("codex", "gpt-5", tools, false, true, false, "")
	want := "Dory loads only its core tools. Find any other Dory tool with `tool_search` (words or `select:name1,name2`) and run it with `tool_call` {name, arguments}."
	if !strings.Contains(got, want) {
		t.Fatalf("expected the deferred search guidance, got:\n%s", got)
	}
	if strings.Contains(got, "ToolSearch") {
		t.Fatalf("Dory search guidance is not the native ToolSearch hint:\n%s", got)
	}
	if !strings.Contains(got, "## Subagents") {
		t.Fatalf("subagents rule must stay visible from the start:\n%s", got)
	}
	if !strings.Contains(got, "- Artifacts:") {
		t.Fatalf("offered deferred group must have a compact index line:\n%s", got)
	}
	if strings.Contains(got, "## Artifacts") {
		t.Fatalf("deferred groups must not keep their detailed rules in the system prompt:\n%s", got)
	}
	if plain := buildInstructions("codex", "gpt-5", tools, false, false, false, ""); strings.Contains(plain, "tool_search") {
		t.Fatalf("search guidance is only for the deferred exposure:\n%s", plain)
	}
}

func TestBuildInstructionsReferences(t *testing.T) {
	for _, got := range []string{
		buildInstructions("codex", "gpt-5", nil, false, false, false, ""),
		buildInstructions("claude", "opus", []string{"artifact_read", "thread_create", "subagent_spawn"}, true, false, false, ""),
	} {
		for _, want := range []string{
			"## References in replies",
			"[Título](dory://thread/<id>)",
			"[Título](dory://artifact/<id>)",
			"[Título](dory://task/<id>)",
			"[Título](dory://pull/<owner>/<repo>/<number>)",
			"[Título](dory://issue/<owner>/<repo>/<number>)",
			"Never write raw UUIDs",
			`Keep "p. N"`,
		} {
			if !strings.Contains(got, want) {
				t.Errorf("references instructions missing %q:\n%s", want, got)
			}
		}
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
		got := buildInstructions("claude", "claude-sonnet", []string{"html_preview", "render_html"}, false, false, false, "")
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

	t.Run("compacts HTML guidance in deferred mode", func(t *testing.T) {
		got := buildInstructions("claude", "claude-sonnet", []string{"html_preview", "render_html"}, true, false, false, "")
		if !strings.Contains(got, "## Visuals in replies") {
			t.Fatalf("visuals are essential and stay complete, got:\n%s", got)
		}
		if !strings.Contains(got, "- HTML:") {
			t.Fatalf("expected compact HTML index line, got:\n%s", got)
		}
		if strings.Contains(got, "## HTML in the chat") || strings.Contains(got, "For mockups or interactive pages") {
			t.Fatalf("deferred HTML group must not keep its detailed rules in the system prompt:\n%s", got)
		}
	})
}

func TestBuildInstructionsDeferredCompaction(t *testing.T) {
	allTools := []string{
		"dory_screenshot", "dory_diagnostics",
		"search", "ensure_thread_task", "save_task", "plan_write",
		"artifact_read", "artifact_edit", "artifact_create",
		"remember", "recall",
		"subagent_spawn", "subagent_status", "subagent_cancel",
		"thread_create", "list_threads", "thread_send",
		"ask_user", "ask_user_async", "request_secret",
		"html_preview", "render_html",
		"show_image",
		"start_service", "list_services", "stop_service",
		"browser_open", "browser_tabs", "browser_close",
		"device_list", "device_open", "device_screenshot",
	}
	full := buildInstructions("codex", "gpt-5", allTools, false, false, false, "")
	doryDeferred := buildInstructions("codex", "gpt-5", allTools, false, true, false, "")
	nativeDeferred := buildInstructions("claude", "opus", allTools, true, false, false, "")

	reduction := 100 * (1 - float64(len(doryDeferred))/float64(len(full)))
	if reduction < 45 {
		t.Fatalf("deferred instructions reduce only %.1f%% (full %d, deferred %d)", reduction, len(full), len(doryDeferred))
	}
	if len(nativeDeferred) >= len(full) {
		t.Fatalf("ToolSearch deferred instructions must be smaller: full %d, deferred %d", len(full), len(nativeDeferred))
	}

	for _, essential := range []string{"## Tasks and plans", "## Memories", "## Subagents", "## Threads", "## Questions", "## Secrets", "## Visuals in replies", "## Long-running processes"} {
		if !strings.Contains(doryDeferred, essential) {
			t.Errorf("deferred instructions lost essential section %q:\n%s", essential, doryDeferred)
		}
		if !strings.Contains(nativeDeferred, essential) {
			t.Errorf("ToolSearch deferred instructions lost essential section %q:\n%s", essential, nativeDeferred)
		}
	}
	for _, summary := range []string{
		"- Diagnostics:", "- Artifacts:",
		"- HTML:", "- Images:", "- Browser:", "- Devices:",
	} {
		if !strings.Contains(doryDeferred, summary) {
			t.Errorf("deferred instructions missing compact summary %q:\n%s", summary, doryDeferred)
		}
	}
	for _, detailed := range []string{
		"## Dory diagnostics", "## Artifacts",
		"## HTML in the chat", "## Images in the chat",
		"## Browser", "## Devices",
		"For PDF artifacts", "hidden=true", "The thread's browser is hybrid",
	} {
		if strings.Contains(doryDeferred, detailed) {
			t.Errorf("deferred instructions still contain detailed rule %q:\n%s", detailed, doryDeferred)
		}
	}
	if !strings.Contains(doryDeferred, "tool_search") || strings.Contains(doryDeferred, "ToolSearch") {
		t.Errorf("Dory deferred hint is wrong:\n%s", doryDeferred)
	}
	if !strings.Contains(nativeDeferred, "ToolSearch") {
		t.Errorf("ToolSearch deferred hint is missing:\n%s", nativeDeferred)
	}
	for _, rule := range []string{
		"subagent_spawn from the dory MCP server",
		"do not poll",
		"A child thread never delegates",
		"use device_* instead of adb input/adb shell",
		"start_service",
		"use dory_screenshot only if the user explicitly asks",
	} {
		if !strings.Contains(nativeDeferred, rule) {
			t.Errorf("ToolSearch deferred summary missing preventive rule %q:\n%s", rule, nativeDeferred)
		}
	}
	t.Logf("instructions bytes: full=%d doryDeferred=%d nativeDeferred=%d reduction=%.1f%%", len(full), len(doryDeferred), len(nativeDeferred), reduction)
}

func TestBuildInstructionsRepoWorkflowOverride(t *testing.T) {
	tools := []string{"search", "ensure_thread_task", "save_task", "plan_write"}
	custom := "Always keep PRs in draft and under 300 lines."

	got := buildInstructions("codex", "gpt-5", tools, false, true, false, "", custom)
	if !strings.Contains(got, "## Workflow\n") || !strings.Contains(got, custom) {
		t.Fatalf("expected custom workflow in instructions, got:\n%s", got)
	}
	if strings.Contains(got, "## Tasks and plans") || strings.Contains(got, "Follow `$dory-workflow`") {
		t.Fatalf("custom workflow must replace default $dory-workflow guidance, got:\n%s", got)
	}

	// Chat threads ignore repo workflow overrides.
	chatGot := buildInstructions("codex", "gpt-5", tools, false, true, true, "", custom)
	if strings.Contains(chatGot, custom) {
		t.Fatalf("chat thread must not include repo workflow, got:\n%s", chatGot)
	}
}

func TestReadRepoWorkflow(t *testing.T) {
	dir := t.TempDir()
	if got := readRepoWorkflow(t.Context(), dir); got != "" {
		t.Fatalf("expected empty workflow when absent, got %q", got)
	}
	wfDir := filepath.Join(dir, ".dory")
	if err := os.MkdirAll(wfDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wfDir, "workflow.md"), []byte("  Custom repo flow  \n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := readRepoWorkflow(t.Context(), dir); got != "Custom repo flow" {
		t.Fatalf("expected trimmed workflow, got %q", got)
	}
}
