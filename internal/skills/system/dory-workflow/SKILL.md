---
name: dory-workflow
description: "How to work on a task with Dory (MCP server `dory`): register it, plan it, read and save memories, hand it over and close it with few calls. Use for any feature, fix or task in a project that Dory tracks, or to resume one."
version: 8
---

# Dory workflow

Dory tracks projects, tasks, plans and memories, and the user follows them in its interface. Keep that state in Dory, never in files. Every Dory call must answer something the next step needs; never call Dory just to load context.

## Model

| Entity | What it is |
|---|---|
| Task | A unit of work with branch, issue and pull request. `stage` is `inbox`, `ready`, `validating`, `done` or `cancelled`; `description` holds the goal, the scope and how to test it. |
| Column | The kanban state. Dory derives it from threads, `stage` and the pull request; never set it directly. |
| Plan | One Markdown document per task. Write it with `plan_write`, change it with `plan_edit`. Only the user accepts it. |
| Memory | A durable decision or lesson. `scope` is `project`, `global` or `node`; `kind` is `decision`, `lesson` or `context`; it has a short `title`. |

Task `stage` is independent from the pull request's `draft`/`open` state: a task can be finished and ready for user review (`stage: "validating"`) while its PR is still in `draft`, or stopped mid-way with a `draft` PR without being ready to validate.

If the work needs a state or field that does not exist, ask the user; do not encode it some other way.

## 1. Start with what you have

- In a Dory thread, the session instructions carry a card with the thread, folder, branch, project, repository and linked task. Trust it; do not call `session_start`, `list_tasks` or `recall` to start.
- Outside a Dory thread, or without a project in the card, call `session_start` once with the repository path. It returns an index, not contents.

## 2. Register the work

1. If the card shows a task, that is the task. Call `get_task` only if the user's message does not already say what to do.
2. Otherwise `search` with two or three key words. Found: `ensure_thread_task(task_id)`. Not found: `ensure_thread_task(title, description)` — pass `issue_number` / `pr_number` if already known so Dory reuses or creates the GitHub task directly. To open a new GitHub issue, use `create_issue` instead of creating it externally. Never create a task without searching first.
3. Write a plan only when the task needs one, and only after `ensure_thread_task`.

## 3. Ask the user

When a decision belongs to the user, ask with `ask_user` from the Dory MCP: one to four questions, each with a short header and two to four options; the user can always answer freely. The thread waits for the answer. Do not leave questions as loose text at the end of a turn.

When you need a password, sudo password, token, API key, PIN or 2FA code, ask with `request_secret`, never in the chat. You get file paths, not values: read a file only inside the command that uses it (`sudo -S -p '' cmd < "$file"`, `tool --token "$(cat "$file")"`) and never print it.

## 4. Memory: read on demand, write rarely

- Read with `recall(query, project_id)` only before a design decision, when you touch an area with known history, or when something behaves unexpectedly. `recall(id)` reads one memory in full.
- Save with `remember(kind, title, content)` only a `decision` the user agreed that outlasts the task, or a `lesson` you verified that the code and its history do not show.
- Do not save what the code, the task, the plan or the pull request already record: no progress, file lists or commit summaries. Keep content short.
- The same title in the same scope updates that memory. Fix a stale one with `remember(id, ...)`.

## 5. Write when the work changes state

Use the answer of each write as its confirmation; do not read it back.

| Moment | Call |
|---|---|
| Scope agreed or changed | `save_task(id, description)` |
| Issue created | `save_task(id, issue_number)` |
| Blocked by another task | `add_task_dependency` |
| Implementation finished & verified | `save_task(id, stage: "validating")` |
| Abandoned | `save_task(id, stage: "cancelled")` |

Dory links the pull request by the task branch; set `pr_number` only when the branch differs.

## 6. Pull requests, hand over and close

- When implementing on a branch/worktree, create the pull request in **draft** mode (`draft: true`) by default and keep pushing updates there. Do **not** mark a draft PR as ready for review unless the user explicitly asks you to.
- When the work is genuinely finished and verified (tests/checks passing), make sure the task description says how to test it, call `save_task(id, stage: "validating")`, and tell the user. That puts the task in **Needs you (Lista para validar)** so the user can review it and mark the PR ready when satisfied.
- Do **not** set `stage: "validating"` if you stopped mid-way, hit an error, were told to pause, or are waiting on a question: leave the current stage as-is so the user knows it is not finished yet.
- If the user asks for an independent check, start one subagent with the `single-test-run` skill.
- A task with an open or draft pull request becomes done when the pull request is merged; never mark it `done` yourself. A task without a PR: `save_task(id, stage: "done")` once the user confirms.

## Dory diagnostics

Use `dory_diagnostics` for node status and recent failures. Only when the user explicitly requests a screenshot of their own Dory interface, use `dory_screenshot` for the originating window. Its visible contents can be private.

## Other Dory tools

- Long-running processes (dev servers, watchers): `start_service`, `stop_service`.
- Passwords, tokens and other private values: `request_secret`.
- Charts, diagrams, tables or mockups shown in the chat: check the page with `html_preview`, then show it with `render_html`.
- Generated or local images shown in the chat: call `show_image(path, title)` instead of linking a `file://` path.
- Subagents: `subagent_spawn`; do not poll, the child's end wakes you.
- The shared browser: `browser_open` for a URL, `browser_show` to reveal an existing tab. Clients choose the layout unless the user asks for `floating=true` or the side panel (`floating=false`). Android devices: `device_*`.
