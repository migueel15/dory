---
name: dory-workflow
description: "How to work in a thread with Dory (MCP server `dory`): register it, plan it, read and save memories, hand it over and close it with few calls. Use for any feature, fix or task in a project that Dory tracks, or to resume one."
version: 11
---

# Dory workflow

Dory tracks projects, tasks, plans and memories, and the user follows them in its interface. Keep that state in Dory, never in files. Every Dory call must answer something the next step needs; never call Dory just to load context.

## Model

| Entity | What it is |
|---|---|
| Thread | Smallest unit of work. It can stand alone or belong to one task. Link each PR to the thread doing the work. |
| Task | An optional shared goal grouping threads, a plan and at most one GitHub issue. `stage` is `inbox`, `ready`, `validating`, `done` or `cancelled`; `description` holds the goal, the scope and how to test it. |
| Column | The kanban state. Dory derives it from threads, `stage`, plans, issue state and relevant PRs. Never set it directly. |
| Plan | One Markdown document per task. Write it with `plan_write`, change it with `plan_edit`. Only the user accepts it. |
| Memory | A durable decision or lesson. `scope` is `project`, `global` or `node`; `kind` is `decision`, `lesson` or `context`; it has a short `title`. |

Task `stage` is independent from the pull request's `draft`/`open` state: a task can be finished and ready for user review (`stage: "validating"`) while its PR is still in `draft`, or stopped mid-way with a `draft` PR without being ready to validate.

If the work needs a state or field that does not exist, ask the user; do not encode it some other way.

## 1. Start with what you have

- In a Dory thread, the session instructions carry a card with the thread, folder, branch, project, repository and linked task. Trust it; do not call `session_start`, `list_tasks` or `recall` to start.
- Outside a Dory thread, or without a project in the card, call `session_start` once with the repository path. It returns an index, not contents.

## 2. Register the work

1. Work in the current thread. A question, investigation or PR does not by itself require a task. Follow project tracking rules. Reuse the linked task when it covers the goal.
2. When a task is needed, search by known issue URL or keywords first. Link an existing goal with `ensure_thread_task(task_id)`. For an existing GitHub issue without a tracked task use `ensure_thread_task(issue_number)`. For a new internal goal use `ensure_thread_task(title, description)`.
3. Use `create_issue` for a new GitHub issue. It can promote an internal task or link a new task to an unassigned thread. If the task already has an issue, a new issue gets a separate task and the thread keeps its original assignment. Keep the issue on the task shared by all contributing threads. Write the shared plan with `plan_write` or `plan_edit` once the task is linked.
4. Use `create_pull` to open a PR on the current thread. For an existing PR or one opened with gh, use `link_pull(repo, number)` if missing. Identify PRs by repository and number. A thread can have several PRs and several threads can share a PR. Avoid the legacy task field `pr_number`.
5. Restoring a thread starts a new cycle. Earlier links remain historical. Use the thread card for current links. `list_pulls` can include earlier cycles. Do not relink historical PRs just because they appear there.

## 3. Ask the user

When a decision belongs to the user, ask with `ask_user` instead of loose text; restarting a machine needs approval first. If the user can answer later while independent steps remain, use `ask_user_async` and end the turn once nothing independent is left. Follow the Questions guidance for their behavior.

## 4. Memory

Use `recall` and `remember` as described in the Memories guidance. Never save what the code, task, plan or pull request already record, such as progress, file lists or commit summaries.

## 5. Write when the work changes state

Use the answer of each write as its confirmation; do not read it back.

| Moment | Call |
|---|---|
| Scope agreed or changed | `save_task(id, description)` |
| Existing issue to attach to an internal task | `save_task(id, issue_number)` |
| Blocked by another task | `add_task_dependency` |
| Whole task finished & verified | `save_task(id, stage: "validating")` |
| Whole task abandoned | `save_task(id, stage: "cancelled")` |

Use a plain issue reference for partial work. Reserve `Closes #N` for the PR completing the shared goal.

## 6. Pull requests, hand over and close

- When implementing on a branch/worktree, create the pull request in **draft** mode (`draft: true`) by default and keep pushing updates there. Do **not** mark a draft PR as ready for review unless the user explicitly asks you to.
- When the whole linked task is finished and verified, make sure the task description says how to test it, call `save_task(id, stage: "validating")`, and tell the user. For a partial delivery, report the thread result and leave the shared stage unchanged.
- Do **not** set `stage: "validating"` if you stopped mid-way, hit an error, were told to pause, or are waiting on a question: leave the current stage as-is so the user knows it is not finished yet.
- If the user asks for an independent check, start one subagent with the `single-test-run` skill.
- Let Dory evaluate auto-archive per thread. It requires the option enabled, an idle thread, no pending PRs in its current cycle, at least one merge and a final completion after the last user activity.
- A merge or archive alone does not establish that the shared goal is complete. Leave PR and issue completion to Dory. For internal tasks without PRs, use `save_task(id, stage: "done")` after the user confirms the whole goal.

Tool-specific rules for diagnostics, browser, devices, services, artifacts, HTML, images, subagents and threads live in the tool descriptions and in the guidance returned by `tool_search`.
