---
name: dory-dev
description: Use when changing or checking the Dory interface or core in its repository.
---

# Dory dev instance

Use this skill to change or check the Dory interface or core in the Dory repository. Each worktree has its own instance with its own data and ports.

## Start

Call `start_service` with command `scripts/dory-dev run`. Then wait for the instance:

```sh
scripts/dory-dev status --wait
```

The JSON output has `url`. If the status fails, read the error field and `scripts/dory-dev logs core --since 5m`.

## See

Open that `url` with `browser_open` and `target: internal`.

Use `browser_resize` with 1920×1080 for desktop and 412×915 for mobile. Use `browser_screenshot` with `show: true` to show the result to the user in the chat.

## Act

Use `browser_read`, `browser_click`, `browser_type`, `browser_key` and `browser_scroll` to drive the page.

## Threads

Create and drive test threads inside the instance:

```sh
scripts/dory-dev call thread_create '{"mode":"chat","model":"haiku","prompt":"…"}'
scripts/dory-dev call thread_send '<json>'
scripts/dory-dev call get_thread '<json>'
```

Run `scripts/dory-dev call --list` to discover the rest of the MCP tools of the instance.

## Diagnose

Use `browser_console` for browser errors. Read the server logs with:

```sh
scripts/dory-dev logs core --since 5m
scripts/dory-dev logs web
```

After changing Go code, run `scripts/dory-dev restart`. A build error keeps the old core running and is printed. The web reloads by itself.

## How much to check

| Change | Check |
|---|---|
| Small: margin, color, text | One screenshot of the affected view, and another at mobile width if it applies |
| Component or flow | Click through the flow, on desktop and mobile, console and logs |
| The user says to only make the change | Nothing |

## Limits

- Three attempts on the same failure, then stop and report.
- Do not open the user's panel unless asked.
- Use harmless prompts in test threads and cheap models.
- Run `scripts/dory-dev stop` when finished.
- GitHub is read-only from the instance, but an agent running inside it still has the user's `gh` and `git`.
