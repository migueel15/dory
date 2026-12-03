#!/usr/bin/env bash
# Nodo de desarrollo para probar la web desde la app de Android. Abre el puerto
# de malla, sirve la web desde disco y la recompila en cuanto cambia; la página
# abierta en la app se recarga sola. Con "pair" muestra un código para emparejar.
set -euo pipefail

cd "$(dirname "$0")/.."
export DORY_DATA_DIR="${DORY_DATA_DIR:-$HOME/.dory/dev}"
export DORY_LISTEN="${DORY_DEV_LISTEN:-127.0.0.1:8082}"
export DORY_MESH_PORT="${DORY_DEV_MESH_PORT:-7720}"
export DORY_NODE_NAME="${DORY_DEV_NODE_NAME:-$(hostname)-dev}"
export DORY_WEB_DIR="$PWD/tmp/web-dev"
BIN=tmp/dory-dev

if [ "${1:-}" = pair ]; then
  exec "$BIN" pair
fi

[ -d web/node_modules ] || (cd web && npm ci --include=dev)
mkdir -p tmp
go build -o "$BIN" ./cmd/dory
(cd web && npx vite build --outDir "$DORY_WEB_DIR" --emptyOutDir --logLevel warn)
(cd web && exec npx vite build --watch --outDir "$DORY_WEB_DIR" --logLevel warn) &
trap 'kill %1 2>/dev/null' EXIT
echo "dev-mobile: en la app, añade el nodo $DORY_NODE_NAME (puerto $DORY_MESH_PORT) y emparéjalo con el código de: scripts/dev-mobile.sh pair"
"$BIN" serve
