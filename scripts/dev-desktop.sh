#!/usr/bin/env bash
# Dory de escritorio en modo desarrollo: arranca la instancia de este worktree
# si no está en marcha y abre Electron apuntando a ella (sin tocar la app instalada).
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
[ -d desktop/node_modules ] || (cd desktop && npm ci --include=dev)

started=0
cleanup() {
  if [ "$started" -eq 1 ]; then
    "$root/scripts/dory-dev" stop >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

state="$("$root/scripts/dory-dev" status 2>/dev/null || true)"
current="$(printf '%s' "$state" | node -p 'try { JSON.parse(require("fs").readFileSync(0, "utf8")).status } catch (e) { "" }')"
if [ "$current" != "ready" ] && [ "$current" != "starting" ]; then
  "$root/scripts/dory-dev" run &
  started=1
fi

status_json="$("$root/scripts/dory-dev" status --wait)"
url="$(printf '%s' "$status_json" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).url')"

cd desktop && DORY_DESKTOP_URL="$url" npm start
