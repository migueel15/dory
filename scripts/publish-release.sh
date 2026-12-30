#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd)"
artifacts_dir="${ARTIFACTS_DIR:-platform-artifacts}"
platforms=(linux darwin windows)
log_dir=$(mktemp -d)
trap 'rm -rf "$log_dir"' EXIT

declare -A pids
for platform in "${platforms[@]}"; do
  PLATFORM="$platform" ASSETS_DIR="$artifacts_dir/platform-$platform" \
    bash "$script_dir/publish-platform.sh" >"$log_dir/$platform.log" 2>&1 &
  pids["$platform"]=$!
done

failed=0
for platform in "${platforms[@]}"; do
  status=0
  wait "${pids[$platform]}" || status=$?
  echo "::group::Publish $platform"
  cat "$log_dir/$platform.log"
  echo "::endgroup::"
  if [ "$status" -ne 0 ]; then
    echo "::error::Falló la publicación de $platform (código $status)"
    failed=1
  fi
done

exit "$failed"
