#!/usr/bin/env bash
# Lists upstream commits the fork has not picked yet, tagged native or js.
# Usage: scripts/upstream-diff.sh [ref]   (default ref: upstream/main)
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
if ! git remote get-url upstream >/dev/null 2>&1; then
  git remote add upstream https://github.com/a-ghorbani/pocketpal-ai.git
fi
git fetch --quiet upstream
exec node scripts/upstream-diff.js "${1:-upstream/main}"
