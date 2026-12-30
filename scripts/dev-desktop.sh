#!/usr/bin/env bash
# Dory Dev de escritorio:
#   sin argumentos: abre la lista de entornos (desktop/dev).
#   install:        crea la entrada «Dory Dev» en el menú de aplicaciones.
#   local:          arranca el entorno de este worktree y abre Electron hacia él.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

cmd="${1:-list}"

case "$cmd" in
  install)
    share="${XDG_DATA_HOME:-$HOME/.local/share}"
    icon_dst="$share/icons/hicolor/512x512/apps/dory-dev.png"
    entry="$share/applications/dory-dev.desktop"
    mkdir -p "$(dirname "$icon_dst")" "$(dirname "$entry")"
    cp "$root/desktop/build/icon-dev.png" "$icon_dst"
    cat >"$entry" <<EOF
[Desktop Entry]
Type=Application
Name=Dory Dev
Comment=Lista de entornos de desarrollo de Dory
Exec="$root/scripts/dev-desktop.sh"
Icon=dory-dev
Terminal=false
Categories=Development;
StartupWMClass=Dory Dev
EOF
    echo "Entrada «Dory Dev» creada en $entry"
    ;;
  local)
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
    ;;
  list)
    [ -d desktop/node_modules ] || (cd desktop && npm ci --include=dev)
    cd desktop && npx electron ./dev/main.js
    ;;
  *)
    echo "Uso: $0 [list|install|local]" >&2
    exit 1
    ;;
esac
