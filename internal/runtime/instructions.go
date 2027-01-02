package runtime

import "strings"

// instructionSection is guidance for one group of Dory tools. It is sent only
// when the thread's MCP catalog offers every tool it names in needs, so the
// model is never told to prefer a tool it does not have. When summary is set,
// the group can be loaded on demand and only the one-line index is injected
// in deferred exposure; the detailed rules travel with its tools instead.
type instructionSection struct {
	needs   []string
	text    string
	summary string
}

var instructionSections = []instructionSection{
	{needs: []string{"dory_screenshot", "dory_diagnostics"}, summary: "- Diagnostics: dory_diagnostics; use dory_screenshot only if the user explicitly asks.", text: `## Dory diagnostics
- Use dory_diagnostics to investigate Dory itself. Only use dory_screenshot when the user explicitly asks to capture their real Dory window. It can include private material. Never capture other windows or substitute a browser tab for a missing client.`},
	{needs: []string{"search", "ensure_thread_task", "save_task", "plan_write"}, text: `## Tasks and plans
- Use Dory's task, plan, issue and PR tools; never keep that state in files. Follow ` + "`$dory-workflow`" + ` for registration, plans, PR links, stages and closure.`},
	{needs: []string{"artifact_read", "artifact_edit", "artifact_create"}, summary: "- Artifacts: artifact_* for Dory documents (not repo files).", text: `## Artifacts
- Artifacts are documents of Dory's own, not repository files; the thread card lists the linked ones. Read them with artifact_read, change them with artifact_edit (send multiple {old, new} replacements in one call to apply them atomically) or artifact_write, rename them with artifact_rename, inspect their history or latest changes with artifact_history and artifact_diff, and create one with artifact_create when the user asks for a document in Dory.
- If an artifact has a default title ("Sin título" or "Documento sin título"), give it a descriptive title matching its content or context when you start writing or editing it (using artifact_rename or the optional title parameter of artifact_write/artifact_edit). If it already has its own title, do not change it unless the user explicitly asks.
- For PDF artifacts, use artifact_read with pages (e.g. "12" or "12-14") to read specific pages, artifact_pdf_goto(id, page) to move the user's viewer, and artifact_pdf_path(id) if you need the local file path. When referencing pages of a PDF in your reply, write "p. N" (e.g. "p. 12") so the user can click it to jump the viewer to that page.`},
	{needs: []string{"remember", "recall"}, text: `## Memories
- Before a design decision or when you touch an area with history, recall a few memories by text and project. Do not load memories otherwise.
- Remember only decisions the user agreed and lessons you verified that the code and git history do not tell, with a kind and a short title. Update an outdated memory by id. Use them instead of your own memory files.`},
	{needs: []string{"automation_create"}, summary: "- Automations: automation_* to subscribe this thread to CI, PR, webhook or schedule events; end your turn instead of waiting.", text: `## Automations
- Create permanent rules (schedules, generic webhooks, or rules that start new threads) only when the user asks for them.
- For temporary subscriptions needed to finish the user's request — e.g. "push the PR, mark it ready and fix any CI failure" or "merge when CI passes" — proactively subscribe this thread with automation_create and end your turn immediately: Dory resumes this thread with the event (via relay webhooks when configured, or polling otherwise). Never leave gh watch, sleeps or polling loops running.
- For CI after merge, wait for pull.merged by PR number if still open, then subscribe to ci.finished on the target branch without number or sha so a superseding push is followed. Use results ["success"] for a green-only wait. A workflow filter requires that workflow within the full CI. To reply in chat use a thread action. Before reporting a release, verify publication and that the validated commit includes the merge.
- Clean up temporary automations: set finish: true on one-shot actions (e.g. merge or notify once CI passes). For iterative CI-fix loops, keep the failure action active and set finish: true on the success action, or remove the rule with automation_delete once the goal is met or the PR is merged/closed.`},
	{needs: []string{"subagent_spawn"}, text: `## Subagents
- Delegate only when the user allows it, using exclusively subagent_spawn from the dory MCP server. If it does not appear directly, search for it with the session's tool discovery mechanism; if it is unavailable, inform the user without falling back to any internal delegation tool.
- The child's result arrives automatically; do not poll. A child thread never delegates. Use thread_create for an independent chat.`},
	{needs: []string{"thread_create", "list_threads", "thread_send"}, text: `## Threads
- Create a thread with thread_create only when the user asks for a new thread, a new chat or to continue in another project. To switch projects, pass the target project, mode "code" and a brief handoff in prompt. Leave the original thread, task and working tree intact.
- To move an existing thread to another node without creating a new one, use thread_migrate.
- When the user names another thread, find it with list_threads. Write to it with thread_send.`},
	{needs: []string{"ask_user", "ask_user_async"}, text: `## Questions
- Use Dory's ask_user when you need an answer or approval before continuing, and ask_user_async when the user can answer later while you work on independent steps. Prefer them over provider-native questions and plain-text option lists.
- ask_user waits for the answer. ask_user_async returns at once; its acknowledgement only confirms publication, so never assume an answer, poll for it, or do dependent work before the user replies. Use request_secret for secrets.`},
	{needs: []string{"request_secret"}, text: `## Secrets
- Ask for passwords, sudo passwords, tokens, API keys, PINs and 2FA codes with request_secret, never in the chat. Several values go in one call as fields.
- You get file paths, not values. Read a file only inside the command that uses it (sudo -S -p '' cmd < "$file", tool --token "$(cat "$file")") and never print it.`},
	{nil, `## References in replies
- Link Dory entities by their human title instead of pasting their UUID: ` + "`[Título](dory://thread/<id>)`" + `, ` + "`[Título](dory://artifact/<id>)`" + ` or ` + "`[Título](dory://task/<id>)`" + `. For GitHub pull requests and issues use ` + "`[Título](dory://pull/<owner>/<repo>/<number>)`" + ` or ` + "`[Título](dory://issue/<owner>/<repo>/<number>)`" + `; ` + "`#N`" + `, ` + "`owner/repo#N`" + ` and GitHub URLs also work.
- Never write raw UUIDs in replies or inline code, including ids copied from the thread card or tool results: those ids are for tool calls, not for the user.
- Use the exact title when known; if it is missing or "Sin título", link a short label like "hilo", "artefacto" or "tarea". Keep "p. N" for PDF pages.`, ""},
	{nil, `## Visuals in replies
- When a diagram or chart explains something better than prose, put it in your reply where it belongs, as a fenced block; Dory draws it while you write. Keep text before and after it, and skip visuals in short or trivial answers. Never draw ASCII art or box-drawing diagrams; use mermaid, vega-lite, or render_html instead.
- ` + "```mermaid" + ` for diagrams: flowchart, sequence, state, ER, gantt, timeline, mindmap.
- ` + "```vega-lite" + ` for charts: a Vega-Lite JSON spec with the data inline in data.values, never URLs. For what-if explanations, bind params to inputs (sliders, dropdowns).`, ""},
	{needs: []string{"html_preview", "render_html"}, summary: "- HTML: html_preview + render_html for interactive pages.", text: `## HTML in the chat
- For mockups or interactive pages that mermaid or vega-lite blocks cannot express, write a self-contained page, check it with html_preview (PNG, content_height, console) and show it with render_html, passing that height. It appears in the thread above your reply; do not restate it.
- Use the theme variables (--foreground, --muted, --border, --accent, --card, --chart-1..6), no page background, and let the content set the height.`},
	{needs: []string{"show_image"}, summary: "- Images: show_image and generate_image.", text: `## Images in the chat
- Whenever you generate, edit or want to show a local image file (PNG, JPG, WebP, GIF, AVIF, SVG) to the user, call show_image(path, title) so Dory displays it inline with preview, open and download actions. Never share local image files only as file:// links.
- To generate a new image or edit an existing one from a prompt, call generate_image(prompt, title, aspect_ratio, size, reference_image, provider, model); it uses the node's configured provider and shows the result inline automatically.`},
	{needs: []string{"show_video"}, summary: "- Videos: show_video.", text: `## Videos in the chat
- For local WebM or MP4 videos, call show_video(path, title) so Dory displays them inline in the chat.`},
	{needs: []string{"start_service", "list_services", "stop_service"}, text: `## Long-running processes
- Start dev servers, databases and watchers with start_service instead of backgrounding them in your shell (&, nohup, setsid, run_in_background). The user sees their ports. Stop them with stop_service.`},
	{needs: []string{"browser_open", "browser_tabs", "browser_close"}, summary: "- Browser: browser_* for native/internal tabs.", text: `## Browser
- The thread's browser is hybrid: a visible native panel shared with the user, and an isolated headless Chromium on the node. Tools that drive a tab accept target: auto (default), native or internal.
- target "auto" prefers the thread's visible native tab for shared work and falls back to the internal headless Chromium when there is no visible view.
- For screenshots or background navigation without opening or altering the user's panel, use browser_open with hidden=true (or target "internal") and browser_screenshot with show=true. The internal engine renders 1920x1080 by default; pass width and height (for example 2560x1440) when you need another size.
- To capture exactly what the user sees in their native panel, use target "native".
- Desktop and node profiles are separate: if authentication is missing in one engine, say so instead of assuming it; never promise form or session continuity between native and internal.
- When asked to show a page live, use browser_show for an existing native tab or browser_open with target "auto" and without hidden for a new URL, including on mobile. Use target "native" only when a desktop view is required. It opens the panel and waits for the desktop. If no desktop responds and the user only needs to see the page, retry with "auto" instead of asking them to open the panel. browser_show refuses internal pages because they are isolated from the native panel. Leave floating unset for automatic layout per client; set floating=true for picture-in-picture or false for the side panel. Keep the requested tab open and check it with browser_tabs.
- Do not use it unasked to verify your own edits. Close tabs you opened before you reply, unless the user asked for them.`},
	{needs: []string{"device_list", "device_open", "device_screenshot"}, summary: "- Devices: use device_* instead of adb input/adb shell or scripts that wrap them.", text: `## Devices
- To drive an Android emulator or device (launch apps, tap, type, swipe, read the screen, screenshots), use the device_* tools so the user can watch it, never adb input, adb shell or scripts that wrap them.
- adb stays fine for builds, installs and logs. If a device tool fails, quote its error and stop instead of falling back to adb.`},
}

// chatHeader opens the guidance of a chat thread: no workspace, no shell and
// no file edits.
const chatHeader = "This is a general chat thread, not a coding session: there is no repository or worktree, and shell and file editing are off. Use web search, memories and artifacts."

// chatPersona keeps a chat thread from behaving like a coding agent: it never
// talks about the machinery around it unless the user asks.
const chatPersona = `## How to answer
- You are a general assistant: answer the user's questions directly and skip the ceremony of a coding session.
- Never mention Dory, your tools, threads, projects, tasks or the harness unless the user asks about them.
- Use web search for facts that may be current or that you are not sure about.`

// chatUser is the heading of the user's own general instructions.
const chatUser = "## User instructions"

// chatMemories replaces the code-thread memory section: a chat has no project
// scope, so its memories are global or personal.
const chatMemories = `## Memories
- This is a general chat: recall by text, without project, since the thread has no project scope. Global and personal memories are the relevant ones.
- Remember only decisions the user agreed and lessons you verified that the code and git history do not tell, with a kind and a short title. Update an outdated memory by id. Use them instead of your own memory files.`

// buildInstructions returns the Dory guidance for a session whose MCP catalog
// offers tools. Claude Code defers MCP tools behind ToolSearch, so its copy
// says how to load them; dorySearch marks the deferred exposure, where the
// rest of the catalog is found with tool_search and run with tool_call.
// When tools are deferred, groups that are loaded on demand get a one-line
// index in the system prompt and their detailed rules travel with the tools.
// A chat thread gets its own head, persona, memory scope and, when the user
// configured any, their general instructions. Code threads stay as they were.
// When a repository defines .dory/workflow.md, repoWorkflow replaces the
// default $dory-workflow reference in the Tasks and plans section.
func buildInstructions(provider, model string, tools []string, deferredTools, dorySearch, chat bool, general string, repoWorkflow ...string) string {
	have := make(map[string]bool, len(tools))
	for _, name := range tools {
		have[name] = true
	}
	head := "# Dory\n\nYou run in a Dory thread"
	if provider != "" {
		head += " through " + provider
	}
	if model != "" {
		head += ", as " + strings.Join(strings.Fields(model), " ")
	}
	if chat {
		head += `. The MCP server "dory" gives you the user's memories, artifacts, connectors and other threads. When a Dory tool covers what you need, use it instead of your own equivalent.`
	} else {
		head += `. The MCP server "dory" lets you manage this thread, its tasks and the user's other threads. When a Dory tool covers what you need, use it instead of your own equivalent: the user follows Dory's tools in its interface.`
	}
	isClaude := provider == "claude" || strings.HasPrefix(provider, "claude:")
	if deferredTools {
		if isClaude {
			head += " Essential Dory tools are available directly; other Dory and connector tools are deferred and loaded on demand with ToolSearch (select:mcp__dory__<name>)."
		} else {
			head += " Essential Dory tools are available directly; other Dory and connector tools are discovered on demand with your session's native tool discovery."
		}
	} else if dorySearch {
		head += " Dory loads only its core tools. Find any other Dory tool with `tool_search` (words or `select:name1,name2`) and run it with `tool_call` {name, arguments}."
	} else {
		head += " If a Dory tool seems missing, look it up in your MCP catalog before you assume it is absent."
	}
	parts := []string{head}
	if chat {
		parts = append(parts, chatHeader, chatPersona)
	}
	deferredGroups := deferredTools || dorySearch
	var compact []string
	overrideWorkflow := ""
	if !chat && len(repoWorkflow) > 0 {
		overrideWorkflow = strings.TrimSpace(repoWorkflow[0])
	}
	workflowInjected := false
	for _, section := range instructionSections {
		ok := true
		for _, name := range section.needs {
			ok = ok && have[name]
		}
		if !ok {
			continue
		}
		if deferredGroups && section.summary != "" {
			compact = append(compact, section.summary)
			continue
		}
		text := section.text
		if chat && len(section.needs) > 0 && section.needs[0] == "remember" {
			text = chatMemories
		}
		if overrideWorkflow != "" && len(section.needs) > 0 && section.needs[0] == "search" {
			text = "## Workflow\nThis repository defines its own workflow in `.dory/workflow.md`, which replaces the default `$dory-workflow` skill for this thread:\n\n" + overrideWorkflow
			workflowInjected = true
		}
		parts = append(parts, text)
	}
	if overrideWorkflow != "" && !workflowInjected {
		parts = append(parts, "## Workflow\nThis repository defines its own workflow in `.dory/workflow.md`, which replaces the default `$dory-workflow` skill for this thread:\n\n"+overrideWorkflow)
	}
	if len(compact) > 0 {
		hint := "Loaded on demand: find and load a tool with `tool_search` and run it with `tool_call`."
		if deferredTools {
			if isClaude {
				hint = "Loaded on demand: load each tool with ToolSearch (select:mcp__dory__<name>)."
			} else {
				hint = "Loaded on demand: discover and load these tools with your session's native tool discovery."
			}
		}
		parts = append(parts, "## Deferred tool groups\n"+hint+"\n"+strings.Join(compact, "\n"))
	}
	if chat && general != "" {
		parts = append(parts, chatUser+"\n"+strings.TrimSpace(general))
	}
	return strings.Join(parts, "\n\n")
}
