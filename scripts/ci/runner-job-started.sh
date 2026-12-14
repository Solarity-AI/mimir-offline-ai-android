#!/usr/bin/env bash
# Job-started hook for this repository's self-hosted runners
# (ACTIONS_RUNNER_HOOK_JOB_STARTED in the runner's .env file).
#
# The runner runs it before every job, outside the workflow files, so a pull
# request that edits a workflow cannot skip it. It refuses:
#   - pull_request_target jobs (they run with the base repo's token),
#   - pull_request jobs whose head branch is in another repository (a fork).
set -euo pipefail

event="${GITHUB_EVENT_NAME:-}"
repo="${GITHUB_REPOSITORY:-}"

case "$event" in
  pull_request_target)
    echo "::error::self-hosted runners do not run pull_request_target jobs"
    exit 1
    ;;
  pull_request | pull_request_review | pull_request_review_comment)
    head_repo="$(node -e '
      const e = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      process.stdout.write(String(e?.pull_request?.head?.repo?.full_name ?? ""));
    ' "${GITHUB_EVENT_PATH:?GITHUB_EVENT_PATH is not set}")"
    if [ -z "$repo" ] || [ "$head_repo" != "$repo" ]; then
      echo "::error::self-hosted runners do not run pull requests from forks (head: ${head_repo:-unknown})"
      exit 1
    fi
    ;;
esac
exit 0
