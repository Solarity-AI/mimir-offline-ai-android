#!/usr/bin/env bash
# Installs the packages and runs the unit tests behind the feature table of the README.
# Needs Node 22.21 or newer. It needs no phone, no Android SDK and no account.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node was not found. Install Node 22.21 or newer from https://nodejs.org, then run ./start.sh again."
  exit 1
fi
if ! node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 21) ? 0 : 1)'; then
  echo "This needs Node 22.21 or newer, and $(node -v) was found. Install a newer Node, then run ./start.sh again."
  exit 1
fi

yarn_version=1.22.22
yarn_1() { npx --yes "yarn@${yarn_version}" "$@"; }

# The unit tests mock llama.rn, so its large native libraries are not downloaded (as in .github/workflows/ci.yml).
RNLLAMA_SKIP_POSTINSTALL=1 yarn_1 install --frozen-lockfile

# 1 group per row of the feature table in README.md, then the screens of the released app.
yarn_1 --silent jest --coverage=false --silent \
  src/services/capability \
  src/services/downloads src/services/modelFolder \
  src/utils/__tests__/memoryEstimator.test.ts src/utils/__tests__/memoryPlanner.test.ts \
  src/services/templates \
  src/services/context \
  src/services/rag \
  scripts/s25 \
  src/screens/Simple

echo "OK: every feature test passed"
