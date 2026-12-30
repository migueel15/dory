#!/usr/bin/env bash
set -euo pipefail

repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
ref="refs/heads/main"
keep="${KEEP_CACHES:-2}"

families=(
  "go-test-Linux-"
  "go-build-Linux-x64-"
  "go-build-macOS-x64-"
  "go-build-macOS-arm64-"
  "go-build-Windows-x64-"
)

all_caches=$(gh api --paginate "repos/${repo}/actions/caches?ref=${ref}&per_page=100" \
  | jq -s '[.[].actions_caches[]?]')

for prefix in "${families[@]}"; do
  ids=$(jq -r --arg prefix "$prefix" --arg ref "$ref" --argjson keep "$keep" '
    map(select(.ref == $ref and (.key | startswith($prefix))))
    | sort_by(.created_at) | reverse
    | .[$keep:][]
    | .id
  ' <<<"$all_caches")

  if [ -z "$ids" ]; then
    echo "Family ${prefix}: nothing to prune (<= ${keep} caches)"
    continue
  fi

  while IFS= read -r id; do
    [ -n "$id" ] || continue
    echo "Deleting cache ${id} (family ${prefix})"
    gh api -X DELETE "repos/${repo}/actions/caches/${id}" >/dev/null
  done <<<"$ids"
done
