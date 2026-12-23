#!/usr/bin/env bash
# Container launcher for ephemeral Android release builds.
# Keeps safe default CPU, memory, PID and Gradle/NDK worker limits while
# honoring host runner settings and enforcing an explicit CPU cap when set.
set -euo pipefail

DEFAULT_CPUS="${RELEASE_CONTAINER_DEFAULT_CPUS:-3}"
MAX_CPUS="${RELEASE_CONTAINER_MAX_CPUS:-}"
DEFAULT_MEM="${RELEASE_CONTAINER_MEMORY:-8g}"
PIDS_LIMIT="${RELEASE_CONTAINER_PIDS_LIMIT:-1024}"
GRADLE_WORKERS="${GRADLE_MAX_WORKERS:-3}"
NDK_JOBS="${ANDROID_NDK_MAX_JOBS:-2}"
NDK_LINK="${ANDROID_NDK_LINK_JOBS:-1}"
CMAKE_JOBS="${CMAKE_BUILD_PARALLEL_LEVEL:-$NDK_JOBS}"
METRO_WORKERS="${METRO_MAX_WORKERS:-1}"

DRY_RUN=0
REQ_CPUS="${MAX_CPUS:-$DEFAULT_CPUS}"
REQ_MEM="$DEFAULT_MEM"
PASS_ARGS=()

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1; shift ;;
    --cpus)
      REQ_CPUS="${2:?--cpus requires a value}"; shift 2 ;;
    --cpus=*)
      REQ_CPUS="${1#*=}"; shift ;;
    --memory|-m)
      REQ_MEM="${2:?--memory requires a value}"; shift 2 ;;
    --memory=*)
      REQ_MEM="${1#*=}"; shift ;;
    --)
      shift
      while [ "$#" -gt 0 ]; do PASS_ARGS+=("$1"); shift; done
      break ;;
    *)
      PASS_ARGS+=("$1"); shift ;;
  esac
done

if [ "${#PASS_ARGS[@]}" -eq 0 ]; then
  echo "Usage: run-release-container.sh [--dry-run] [--cpus N] [--memory M] [docker run args...] IMAGE [CMD...]" >&2
  exit 2
fi

valid_cpus="$(awk -v r="$REQ_CPUS" 'BEGIN { print (r ~ /^[0-9]+(\.[0-9]+)?$/ && r + 0 > 0) ? 1 : 0 }')"
if [ "$valid_cpus" != "1" ]; then
  echo "run-release-container: invalid --cpus value ($REQ_CPUS)" >&2
  exit 1
fi

if [ -n "$MAX_CPUS" ]; then
  over_cap="$(awk -v r="$REQ_CPUS" -v m="$MAX_CPUS" 'BEGIN { print (r + 0 > m + 0) ? 1 : 0 }')"
  if [ "$over_cap" = "1" ]; then
    echo "run-release-container: requested --cpus $REQ_CPUS exceeds container cap ($MAX_CPUS CPUs)" >&2
    exit 1
  fi
fi

DOCKER_CMD="${DOCKER_BIN:-$(command -v docker || echo /usr/bin/docker)}"
CMD=(
  "$DOCKER_CMD" run
  --cpus "$REQ_CPUS"
  --memory "$REQ_MEM"
  --pids-limit "$PIDS_LIMIT"
  -e "GRADLE_MAX_WORKERS=$GRADLE_WORKERS"
  -e "ANDROID_NDK_MAX_JOBS=$NDK_JOBS"
  -e "ANDROID_NDK_LINK_JOBS=$NDK_LINK"
  -e "CMAKE_BUILD_PARALLEL_LEVEL=$CMAKE_JOBS"
  -e "MAKEFLAGS=-j$NDK_JOBS"
  -e "METRO_MAX_WORKERS=$METRO_WORKERS"
  -e "GRADLE_OPTS=-Dorg.gradle.workers.max=$GRADLE_WORKERS"
  "${PASS_ARGS[@]}"
)

if [ "$DRY_RUN" = "1" ]; then
  printf '%s' "${CMD[0]}"
  for tok in "${CMD[@]:1}"; do printf ' %s' "$tok"; done
  printf '\n'
  exit 0
fi

exec "${CMD[@]}"
