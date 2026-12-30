---
name: dory-dev
description: Use when changing or checking the Dory interface or core in its repository.
---

# Dory dev instance

Use this skill to change or check the Dory interface or core in the Dory repository. Each worktree has its own instance with its own data and ports.

Before changing the interface, read `design.md` at the repository root and follow it.

`design.md` is a living guide. When the user asks for something that differs from it, the user wins. When the user accepts or rejects an interface choice that applies beyond one view, update `design.md` in the same branch without asking, and tell the user which rule changed. Never add your own preferences or unaccepted proposals. Follow its section «Cómo cambia esta guía».

## Start

Call `start_service` with command `scripts/dory-dev run`. Then wait for the instance:

```sh
scripts/dory-dev status --wait
```

The JSON output has `url`. If the status fails, read the error field and `scripts/dory-dev logs core --since 5m`.

## Data

`run --seed copy|demo|empty` chooses the data on start. `copy` is the default on the first start. Seeding a stopped instance uses `seed --copy|--demo|--empty` (with optional `--projects` and `--threads`).

Use `demo` for screenshots and videos in a pull request. `copy` contains real user data. The Usage page and the remaining limits read the user's real providers with any data: never put them in a pull request.

## See

Open that `url` with `browser_open` and `target: internal`.

Use `browser_resize` with 1920×1080 for desktop and 412×915 for mobile. For mobile add `touch: true`, so the page has a finger instead of a mouse. Set the theme with `browser_resize {theme}`. Use `browser_screenshot` with `show: true` to show the result to the user in the chat.

## Act

Use `browser_read` before acting. Use `browser_wait` before acting or taking a screenshot.

Use `browser_click`, `browser_type`, `browser_key` and `browser_scroll` to drive the page. Also use `browser_hover`, `browser_drag`, `browser_select`, `browser_upload` and `browser_eval`.

The mouse really travels between points and triggers every hover it crosses. For several stops, use one `browser_act` with `mouse` steps (`selector` or `x`, `y`, plus `pause_ms`, `click`, or `press` and a later `release` to drag, long press or swipe) instead of separate calls. Use `wait_for` in a step (`selector`, `text`, `gone`, `event` or `expression`) to react to the interface while still holding, instead of guessing a pause. Its `keyboard` list types and presses keys at the same time; coordinate both with `at_ms` and `after`.

## Threads

Create and drive test threads inside the instance:

```sh
scripts/dory-dev call thread_create '{"mode":"chat","model":"haiku","prompt":"…"}'
scripts/dory-dev call thread_send '<json>'
scripts/dory-dev call get_thread '<json>'
```

Run `scripts/dory-dev call --list` to discover the rest of the MCP tools of the instance.

### Replay provider

Use the `replay` provider («Reproducción (dev)») for test threads with no cost. Its models are `general`, `plan`, `permiso`, `pregunta`, `comandos`, `error`, `turnos` and `larga`. `permiso` needs the thread in `approval-required`. Use a real cheap model only when a real agent is needed.

## Video

For animations and flows, call `browser_record_start`, perform the actions and call `browser_record_stop`. Group mouse movements in one `browser_act` so the video has no waits between them. With `show` (the default) the video appears in the chat of the calling thread. Show an existing video with `show_video`.

Use `scripts/dory-dev clip <vídeo> [--gif]` for a pull request or to share. Clip changes the timing, so use the original to judge an animation.

## Diagnose

Use `browser_console` for browser errors, with `level: warning` and `since_seconds`. Read the server logs with:

```sh
scripts/dory-dev logs core --since 5m
scripts/dory-dev logs web
```

Go code rebuilds and restarts automatically; run `scripts/dory-dev restart` only if you want to force a restart. A build error keeps the old core running and is printed. The web forwards directly to Vite (there is no `web-build`) and reloads by itself.

## How much to check

| Change | Check |
|---|---|
| Small: margin, color, text | One screenshot of the affected view, and another at mobile width if it applies |
| Component or flow | Click through the flow, on desktop and mobile, console and logs |
| Animation or transition | The above and a short video |
| The user says to only make the change | Nothing |

## Limits

- Three attempts on the same failure, then stop and report.
- Do not open the user's panel unless asked.
- Use harmless prompts in test threads and cheap models.
- Run `scripts/dory-dev stop` when finished.
- GitHub is read-only from the instance, but an agent running inside it still has the user's `gh` and `git`.

## Personal relay simulator

To work on the personal relay, run a local fake Cloudflare that executes the uploaded Worker with Miniflare. Install once with `npm ci --prefix scripts/relay-dev`, then call `start_service` with `node scripts/relay-dev/server.mjs --port 8978`.

Start the instance with `DORY_RELAY_SIM_URL=http://127.0.0.1:8978 scripts/dory-dev run` (the core inherits it; only isolated instances read it, and the client id `dory-dev` is implied). Error switches and state options are in `scripts/relay-dev/README.md`. Stop the service when finished.
