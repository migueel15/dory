package runtime

import "strings"

// instructionSection is guidance for one group of Dory tools. It is sent only
// when the thread's MCP catalog offers every tool it names in needs, so the
// model is never told to prefer a tool it does not have.
type instructionSection struct {
	needs []string
	text  string
}

var instructionSections = []instructionSection{
	{[]string{"dory_screenshot", "dory_diagnostics"}, `## Dory diagnostics
- Use dory_diagnostics to investigate Dory itself. Only use dory_screenshot when the user explicitly asks to capture their real Dory window. It can include private material. Never capture other windows or substitute a browser tab for a missing client.`},
	{[]string{"search", "ensure_thread_task", "save_task", "plan_write"}, `## Tasks and plans
- Dory is the source of truth for tasks, plans and memories; never keep them in files. Read only what the next step needs.
- The thread is the unit of work. An optional task groups threads around a shared goal, plan and GitHub issue. Follow project tracking rules. Reuse the linked task or search before using ensure_thread_task. Use issue_number for an existing issue, create_issue for a new one and plan_write or plan_edit for the shared plan.
- Link each PR to its thread with create_pull or, for existing PRs including those opened with gh, link_pull(repo, number) if missing. Avoid the legacy task pr_number. A thread can have several PRs. After restoration, earlier links are history.
- Task stage (inbox, ready, validating, done, cancelled) is independent from the PR draft/open state. Keep it accurate as the work progresses.
- When implementing on a branch/worktree, open the pull request as a draft (draft: true) by default and push commits there; do not mark a draft PR ready for review unless the user asks for it.
- When the entire linked task is finished and verified, call save_task(id, stage: "validating") so the user knows it is ready to review (even if the PR is still a draft or there is no PR). Never set validating if you stopped mid-way, hit a blocker, or are waiting on a question.
- Write to Dory only when the work changes state: agreed scope, plan, validating handoff, issue or pull request, cancellation. A write's answer confirms it; do not read it back.
- Report partial deliveries without changing the shared stage. Reserve Closes #N for the PR completing the issue. Let Dory evaluate each thread for archival and aggregate task progress. Never mark a task done based on one merge or archive.`},
	{[]string{"artifact_read", "artifact_edit", "artifact_create"}, `## Artifacts
- Artifacts are documents of Dory's own, not repository files; the thread card lists the linked ones. Read them with artifact_read, change them with artifact_edit (send multiple {old, new} replacements in one call to apply them atomically) or artifact_write, rename them with artifact_rename, inspect their history or latest changes with artifact_history and artifact_diff, and create one with artifact_create when the user asks for a document in Dory.
- If an artifact has a default title ("Sin título" or "Documento sin título"), give it a descriptive title matching its content or context when you start writing or editing it (using artifact_rename or the optional title parameter of artifact_write/artifact_edit). If it already has its own title, do not change it unless the user explicitly asks.
- For PDF artifacts, use artifact_read with pages (e.g. "12" or "12-14") to read specific pages, artifact_pdf_goto(id, page) to move the user's viewer, and artifact_pdf_path(id) if you need the local file path. When referencing pages of a PDF in your reply, write "p. N" (e.g. "p. 12") so the user can click it to jump the viewer to that page.`},
	{[]string{"remember", "recall"}, `## Memories
- Before a design decision or when you touch an area with history, recall a few memories by text and project. Do not load memories otherwise.
- Remember only decisions the user agreed and lessons you verified that the code and git history do not tell, with a kind and a short title. Update an outdated memory by id. Use them instead of your own memory files.`},
	{[]string{"subagent_spawn", "subagent_status", "subagent_cancel"}, `## Subagents
- Use subagent_spawn instead of your native subagent tool (Agent, Task, spawn_agent), so the user can follow the child in Dory.
- Do not poll subagent_status, sleep or loop: the child's end wakes you. Cancel a child you no longer need with subagent_cancel.
- As a subagent, do the work yourself and start no subagents unless your task says to.`},
	{[]string{"thread_create", "list_threads", "thread_send"}, `## Threads
- Create a thread with thread_create only when the user asks for a new thread, a new chat or to continue in another project. To switch projects, pass the target project, mode "code" and a brief handoff in prompt. Leave the original thread, task and working tree intact. "Subagent", "delegate" and "in parallel" mean subagent_spawn.
- When the user names another thread, find it with list_threads. Write to it with thread_send.`},
	{[]string{"ask_user", "ask_user_async"}, `## Questions
- Use Dory's ask_user when you need an answer or approval before continuing. Use Dory's ask_user_async when the user can answer later while you work on independent steps. Prefer these Dory tools over provider-native questions and plain-text option lists. An asynchronous acknowledgement only confirms publication. Never assume an answer, poll for it, or perform dependent work before the user replies. Use request_secret for secrets.`},
	{[]string{"request_secret"}, `## Secrets
- Ask for passwords, sudo passwords, tokens, API keys, PINs and 2FA codes with request_secret, never in the chat. Several values go in one call as fields.
- You get file paths, not values. Read a file only inside the command that uses it (sudo -S -p '' cmd < "$file", tool --token "$(cat "$file")") and never print it.`},
	{nil, "## Visuals in replies\n" +
		"- When a diagram or chart explains something better than prose, put it in your reply where it belongs, as a fenced block; Dory draws it while you write. Keep text before and after it, and skip visuals in short or trivial answers. Never draw ASCII art or box-drawing diagrams; use mermaid, vega-lite, or render_html instead.\n" +
		"- ```mermaid for diagrams: flowchart, sequence, state, ER, gantt, timeline, mindmap.\n" +
		"- ```vega-lite for charts: a Vega-Lite JSON spec with the data inline in data.values, never URLs. For what-if explanations, bind params to inputs (sliders, dropdowns)."},
	{[]string{"html_preview", "render_html"}, `## HTML in the chat
- For mockups or interactive pages that mermaid or vega-lite blocks cannot express, write a self-contained page, check it with html_preview (PNG, content_height, console) and show it with render_html, passing that height. It appears in the thread above your reply; do not restate it.
- Use the theme variables (--foreground, --muted, --border, --accent, --card, --chart-1..6), no page background, and let the content set the height.`},
	{[]string{"show_image"}, `## Images in the chat
- Whenever you generate, edit or want to show a local image file (PNG, JPG, WebP, GIF, AVIF, SVG) to the user, call show_image(path, title) so Dory displays it inline with preview, open and download actions. Never share local image files only as file:// links.
- To generate a new image or edit an existing one from a prompt, call generate_image(prompt, title, aspect_ratio, size, reference_image, provider, model); it uses the node's configured provider and shows the result inline automatically.`},
	{[]string{"start_service", "list_services", "stop_service"}, `## Long-running processes
- Start dev servers, databases and watchers with start_service instead of backgrounding them in your shell (&, nohup, setsid, run_in_background). The user sees their ports. Stop them with stop_service.`},
	{[]string{"browser_open", "browser_tabs", "browser_close"}, `## Browser
- The thread's browser is hybrid: a visible native panel shared with the user, and an isolated headless Chromium on the node. Tools that drive a tab accept target: auto (default), native or internal.
- target "auto" prefers the thread's visible native tab for shared work and falls back to the internal headless Chromium when there is no visible view.
- For screenshots or background navigation without opening or altering the user's panel, use browser_open with hidden=true (or target "internal") and browser_screenshot with show=true. The internal engine renders 1920x1080 by default; pass width and height (for example 2560x1440) when you need another size.
- To capture exactly what the user sees in their native panel, use target "native".
- Desktop and node profiles are separate: if authentication is missing in one engine, say so instead of assuming it; never promise form or session continuity between native and internal.
- When asked to show a page live, use browser_show for an existing native tab or browser_open with target "auto" and without hidden for a new URL, including on mobile. Use target "native" only when a desktop view is required. It opens the panel and waits for the desktop. If no desktop responds and the user only needs to see the page, retry with "auto" instead of asking them to open the panel. browser_show refuses internal pages because they are isolated from the native panel. Leave floating unset for automatic layout per client; set floating=true for picture-in-picture or false for the side panel. Keep the requested tab open and check it with browser_tabs.
- Do not use it unasked to verify your own edits. Close tabs you opened before you reply, unless the user asked for them.`},
	{[]string{"device_list", "device_open", "device_screenshot"}, `## Devices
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
// A chat thread gets its own head, persona, memory scope and, when the user
// configured any, their general instructions. Code threads stay as they were.
func buildInstructions(provider, model string, tools []string, deferredTools, dorySearch, chat bool, general string) string {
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
	if deferredTools {
		head += " Dory tools are deferred: load them with ToolSearch (select:mcp__dory__<name>) before you call them."
	} else if dorySearch {
		head += " Dory loads only its core tools. Find any other Dory tool with `tool_search` (words or `select:name1,name2`) and run it with `tool_call` {name, arguments}."
	} else {
		head += " If a Dory tool seems missing, look it up in your MCP catalog before you assume it is absent."
	}
	parts := []string{head}
	if chat {
		parts = append(parts, chatHeader, chatPersona)
	}
	for _, section := range instructionSections {
		ok := true
		for _, name := range section.needs {
			ok = ok && have[name]
		}
		if ok {
			text := section.text
			if chat && len(section.needs) > 0 && section.needs[0] == "remember" {
				text = chatMemories
			}
			parts = append(parts, text)
		}
	}
	if chat && general != "" {
		parts = append(parts, chatUser+"\n"+strings.TrimSpace(general))
	}
	return strings.Join(parts, "\n\n")
}
