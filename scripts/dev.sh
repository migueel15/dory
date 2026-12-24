#!/usr/bin/env bash
# Arranca la instancia de desarrollo de este worktree.
set -euo pipefail

exec "$(cd "$(dirname "$0")" && pwd)/dory-dev" run "$@"
