---
name: dory-workflow
description: "How to work in a thread with Dory (MCP server `dory`): register it, plan it, hand it over and close it with few calls. Use for any feature, fix or task in a project that Dory tracks, or to resume one."
version: 12
---

# Dory workflow

Dory tracks projects, tasks, plans and memories, and the user follows them in its interface. Keep that state in Dory, never in files. Every Dory call must answer something the next step needs; never call Dory just to load context.

## Model

| Entity | What it is |
|---|---|
| Thread | Smallest unit of work. It can stand alone or belong to one task. Link each PR to the thread doing the work. |
| Task | Shared goal grouping threads, a plan and at most one GitHub issue. `stage` is `inbox`, `ready`, `validating`, `done` or `cancelled`; `description` holds the goal, the scope and how to test it. |
| Column | The kanban state. Dory derives it from threads, `stage`, plans, issue state and relevant PRs. Never set it directly. |
| Plan | One Markdown document per task. Write it with `plan_write`, change it with `plan_edit`. Only the user accepts it. |
| Memory | A durable decision or lesson. `scope` is `project`, `global` or `node`; `kind` is `decision`, `lesson` or `context`; it has a short `title`. |

Task `stage` is independent from the pull request's `draft`/`open` state: a task can be ready for user review (`stage: "validating"`) or stopped mid-way independently of the PR state.

If the work needs a state or field that does not exist, ask the user; do not encode it some other way.

## 1. Start with what you have

- In a Dory thread, the session instructions carry a card with the thread, folder, branch, project, repository and linked task. Trust it; do not call `session_start`, `list_tasks` or `recall` to start.
- Outside a Dory thread, or without a project in the card, call `session_start` once with the repository path. It returns an index, not contents.

## 2. Register the work

1. Pure questions or explorations do not require a task.
2. Any thread that implements changes or opens a PR **must** have a linked task. Reuse the linked task when it covers the goal; otherwise search first by issue URL or keywords, then link an existing task with `ensure_thread_task(task_id)`, link an existing GitHub issue with `ensure_thread_task(issue_number)`, or create an internal task with `ensure_thread_task(title, description)`.
3. Use `create_issue` for a new GitHub issue. It can promote an internal task or link a new task to an unassigned thread. If the task already has an issue, a new issue gets a separate task and the thread keeps its original assignment. Write the shared plan with `plan_write` or `plan_edit` when needed once the task is linked.
4. Use `create_pull` to open a PR on the current thread, or `link_pull(repo, number)` for an existing PR. Identify PRs by repository and number. A thread can have several PRs and several threads can share a PR. Avoid the legacy task field `pr_number`.
5. Restoring a thread starts a new cycle. Earlier links remain historical. Use the thread card for current links and do not relink historical PRs.

## 3. Write when the work changes state

Use the answer of each write as its confirmation; do not read it back.

| Moment | Call |
|---|---|
| Scope agreed or changed | `save_task(id, description)` |
| Existing issue to attach to an internal task | `save_task(id, issue_number)` |
| Blocked by another task | `add_task_dependency` |
| Whole task finished & verified | `save_task(id, stage: "validating")` |
| Whole task abandoned | `save_task(id, stage: "cancelled")` |

Use a plain issue reference for partial work. Reserve `Closes #N` for the PR completing the shared goal.

## 4. Pull requests, hand over and close

- When implementing on a branch/worktree, open the pull request in **draft** mode (`draft: true`) and push updates there.
- When the thread's work is finished and verified, mark the pull request as **ready for review** automatically.
- When the whole linked task is finished and verified, make sure the task `description` says how to test it, call `save_task(id, stage: "validating")`, and tell the user. For a partial delivery, report the thread result and leave the shared `stage` unchanged.
- Do **not** mark the PR as ready or set `stage: "validating"` if you stopped mid-way, hit an error, were told to pause, or are waiting on a question: leave the PR in `draft` and the current `stage` as-is.
- Let Dory evaluate auto-archive per thread and handle PR/issue completion. For internal tasks without PRs, use `save_task(id, stage: "done")` after the user confirms the whole goal.
