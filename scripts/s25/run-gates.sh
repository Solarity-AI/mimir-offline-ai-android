#!/usr/bin/env bash
#
# Galaxy S25 device gates and benchmark (docs/device-gates.md).
#
# Runs on a Mac or Linux host whose adb reaches the phone (Wi-Fi adb). It
# installs the e2e APK, lets the app download the pinned test models, drives
# each gate through the in-app benchmark runner (pocketpal://e2e/benchmark),
# pulls the runner's JSON reports and the crash log, then builds report.json
# and report.md with scripts/s25/cli.ts. This script only collects evidence;
# every pass/fail rule lives in scripts/s25/report.ts.
#
# Exit codes: 0 every gate passed, 1 a gate failed or did not run,
#             2 usage error, 3 no device, app or tool.
#
# Bash 3.2 compatible (macOS): no associative arrays, no mapfile.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

# The one place the app id lives. The e2e flavor carries the automation
# bridge; the prod flavor ignores the runner deep link.
APP_ID="${S25_APP_ID:-com.solarityai.mimir.e2e}"

ADB="${ADB:-adb}"
NODE="${NODE:-node}"
FIXTURES="${S25_FIXTURES:-$REPO_DIR/e2e/fixtures/s25-models.json}"
POLL_S="${S25_POLL_S:-5}"
RUN_TIMEOUT_S="${S25_RUN_TIMEOUT_S:-3600}"
DOWNLOAD_TIMEOUT_S="${S25_DOWNLOAD_TIMEOUT_S:-5400}"
DL_START_TIMEOUT_S="${S25_DL_START_TIMEOUT_S:-120}"
DL_INTERRUPT_MIN_S="${S25_DL_INTERRUPT_MIN_S:-3}"
DL_INTERRUPT_MAX_S="${S25_DL_INTERRUPT_MAX_S:-10}"
BENCH_COOLDOWN_S="${S25_BENCH_COOLDOWN_S:-30}"
LIFECYCLE_PAUSE_S="${S25_LIFECYCLE_PAUSE_S:-20}"
DEEP_LINK='pocketpal://e2e/benchmark?autostart=1'

GATE_SPEC="all"
BACKEND_SPEC="cpu,gpu"
APK=""
CONNECT=""
OUT=""
BASELINE=""
DRY_RUN=false

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Runs the Galaxy S25 device gates on the phone adb is connected to.

Options:
  --gates <spec>      all (default), mvp, bench, or a comma list of:
                      download, models, benchmark, cycles, cold-load,
                      corrupt, lifecycle, offline (guided: you use the
                      app, so it runs only by name)
  --apk <file>        install this e2e APK first (default: use the
                      installed app)
  --connect <ip:port> run 'adb connect' first (Wireless debugging port)
  --backends <list>   benchmark backends (default: cpu,gpu)
  --baseline <file>   benchmark baseline (default:
                      e2e/baselines/benchmark/<device slug>.json if present)
  --out <dir>         evidence and report folder (default:
                      e2e/debug-output/s25/<timestamp>)
  --dry-run           check the device and print the plan; change nothing
  -h, --help          show this help

Environment:
  ANDROID_SERIAL      which device, when adb sees more than one
  S25_APP_ID          app id (default: $APP_ID)
  S25_POLL_S, S25_RUN_TIMEOUT_S, S25_DOWNLOAD_TIMEOUT_S, ...  timings
EOF
}

die() {
  local code="$1"
  shift
  echo "run-gates: $*" >&2
  exit "$code"
}

need_value() {
  [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || die 2 "$1 needs a value (see --help)"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --gates) need_value "$@"; GATE_SPEC="$2"; shift 2 ;;
    --apk) need_value "$@"; APK="$2"; shift 2 ;;
    --connect) need_value "$@"; CONNECT="$2"; shift 2 ;;
    --backends) need_value "$@"; BACKEND_SPEC="$2"; shift 2 ;;
    --baseline) need_value "$@"; BASELINE="$2"; shift 2 ;;
    --out) need_value "$@"; OUT="$2"; shift 2 ;;
    --dry-run) DRY_RUN=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die 2 "unknown option '$1' (see --help)" ;;
  esac
done

[[ -z "$APK" || -f "$APK" ]] || die 2 "APK not found: $APK"

command -v "$NODE" >/dev/null 2>&1 || die 3 "node not found on PATH (Node 22.18 or newer runs scripts/s25/cli.ts)"

s25() {
  "$NODE" --disable-warning=ExperimentalWarning \
    --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \
    "$SCRIPT_DIR/cli.ts" "$@" --fixtures "$FIXTURES"
}

# Resolve the gate list and every loop count from scripts/s25/gates.ts.
# Sets GATES, BACKENDS, BENCH_PASSES, DL_INTERRUPTIONS, COLD_LOAD_COUNT,
# CORRUPT_CASES, LIFECYCLE_CELLS, OFFLINE_STEPS, OFFLINE_INTERVAL_S and
# OFFLINE_MIN_SAMPLES.
PLAN="$(s25 plan --gates "$GATE_SPEC" --backends "$BACKEND_SPEC")" || exit 2
eval "$PLAN"
OFFLINE_INTERVAL_S="${S25_OFFLINE_INTERVAL_S:-$OFFLINE_INTERVAL_S}"

# ---------------------------------------------------------------- device

command -v "$ADB" >/dev/null 2>&1 ||
  die 3 "adb not found on PATH. Install Android platform-tools, then pair the phone (docs/device-gates.md)."

if [[ -n "$CONNECT" ]]; then
  # adb connect exits 0 even when it fails; the state check below decides.
  "$ADB" connect "$CONNECT" >/dev/null 2>&1 || true
  ANDROID_SERIAL="${ANDROID_SERIAL:-$CONNECT}"
fi

if [[ -z "${ANDROID_SERIAL:-}" ]]; then
  DEVICES="$("$ADB" devices 2>/dev/null | awk 'NR > 1 && $2 == "device" { print $1 }')"
  COUNT="$(printf '%s' "$DEVICES" | grep -c . || true)"
  if [[ "$COUNT" -eq 0 ]]; then
    die 3 "no Android device connected. Pair the phone (Wireless debugging, 'adb pair'), then 'adb connect <ip:port>' or pass --connect (docs/device-gates.md)."
  fi
  if [[ "$COUNT" -gt 1 ]]; then
    die 3 "adb sees $COUNT devices; set ANDROID_SERIAL to the phone to test."
  fi
  ANDROID_SERIAL="$DEVICES"
fi
export ANDROID_SERIAL

STATE="$("$ADB" -s "$ANDROID_SERIAL" get-state 2>&1 || true)"
case "$STATE" in
  device) ;;
  *unauthorized*) die 3 "the phone has not allowed this computer: unlock it and accept the debugging prompt." ;;
  *offline*) die 3 "the phone is offline to adb: reconnect it ('adb connect <ip:port>') and retry." ;;
  *) die 3 "no usable device for ANDROID_SERIAL (adb says: ${STATE:-nothing}). Connect the phone first (docs/device-gates.md)." ;;
esac

a() { "$ADB" -s "$ANDROID_SERIAL" "$@"; }
# adb shell inherits stdin and would consume the remaining model rows.
ash() { a shell "$@" </dev/null 2>/dev/null | tr -d '\r' || true; }
prop() { ash getprop "$1"; }

DEVICE_MODEL="$(prop ro.product.model)"
REMOTE_DIR="/sdcard/Android/data/$APP_ID/files"

if [[ -z "$BASELINE" ]]; then
  SLUG="$("$NODE" -e 'process.stdout.write(require(process.argv[1]).device.slug)' "$FIXTURES")"
  BASELINE="$REPO_DIR/e2e/baselines/benchmark/$SLUG.json"
fi

echo "Device: ${DEVICE_MODEL:-unknown} (Android $(prop ro.build.version.release))"
echo "App: $APP_ID"
echo "Gates: $GATES"
echo "Backends: $BACKENDS"
echo "APK: ${APK:-use the installed app}"
if [[ -f "$BASELINE" ]]; then
  echo "Baseline: $(basename "$BASELINE")"
else
  echo "Baseline: none yet"
fi

if [[ "$DRY_RUN" == true ]]; then
  echo "Dry run: nothing installed, launched or changed."
  exit 0
fi

# ---------------------------------------------------------------- setup

OUT="${OUT:-$REPO_DIR/e2e/debug-output/s25/$(date -u +%Y%m%dT%H%M%SZ)}"
mkdir -p "$OUT/gates"
cp "$FIXTURES" "$OUT/fixtures.json"

if [[ -n "$APK" ]]; then
  echo "Installing $(basename "$APK")"
  a install -r "$APK" >/dev/null || die 3 "adb install failed for $APK"
  APK_SHA="$(shasum -a 256 "$APK" 2>/dev/null || sha256sum "$APK")"
  APK_SHA="${APK_SHA%% *}"
else
  APK_SHA="installed"
fi
ash pm path "$APP_ID" | grep -q '^package:' ||
  die 3 "$APP_ID is not installed. Pass --apk with an e2e build (yarn android:build:e2e)."

{
  echo "APP_ID=$APP_ID"
  echo "GATES=$GATES"
  echo "BACKENDS=$BACKENDS"
  echo "DEVICE_MODEL=$DEVICE_MODEL"
  echo "DEVICE_SOC=$(prop ro.soc.model)"
  echo "ANDROID_RELEASE=$(prop ro.build.version.release)"
  echo "ANDROID_SDK=$(prop ro.build.version.sdk)"
  echo "COMMIT=$(git -C "$REPO_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  echo "LLAMA_RN_VERSION=$("$NODE" -p 'require(process.argv[1]).dependencies["llama.rn"]' "$REPO_DIR/package.json" 2>/dev/null || echo unknown)"
  echo "APK_SHA256=$APK_SHA"
  echo "STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
} >"$OUT/run.env"

a shell mkdir -p "$REMOTE_DIR" >/dev/null 2>&1 || true

# ---------------------------------------------------------------- helpers

GATE=""
GDIR=""

record() { # attempt case wait report sha256 note
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "${4:--}" "${5:--}" "${6:--}" >>"$GDIR/attempts.tsv"
}

push_config() { # gate
  local cfg="$GDIR/bench-config.json"
  s25 bench-config "$1" --gates "${GATES// /,}" --backends "$BACKENDS" >"$cfg"
  a push "$cfg" "$REMOTE_DIR/bench-config.json" >/dev/null
}

stop_app() { a shell am force-stop "$APP_ID" >/dev/null 2>&1 || true; }

# Cold start: stop the app, drop old reports, open the runner with autostart.
launch_runner() {
  stop_app
  a shell "rm -f $REMOTE_DIR/benchmark-report-*.json" >/dev/null 2>&1 || true
  a shell "am start -W -a android.intent.action.VIEW -d '$DEEP_LINK' -p $APP_ID" >/dev/null 2>&1 || true
}

latest_report() {
  ash "ls $REMOTE_DIR/benchmark-report-*.json" | grep '\.json$' | sort | tail -n 1 || true
}

app_alive() { [[ -n "$(ash pidof "$APP_ID")" ]]; }

row_count() {
  local r
  r="$(latest_report)"
  [[ -n "$r" ]] || { echo 0; return; }
  ash "grep -c '\"model_id\"' $r" | head -n 1 || echo 0
}

# Waits for the runner's terminal `outcome`. Sets WAIT to complete, error,
# died or timeout.
wait_outcome() { # timeout_s
  local limit="$1" waited=0 r line misses=0
  WAIT="timeout"
  while :; do
    r="$(latest_report)"
    if [[ -n "$r" ]]; then
      line="$(ash "grep '\"outcome\"' $r" || true)"
      case "$line" in
        *'"complete"'*) WAIT="complete"; return ;;
        *'"error'*) WAIT="error"; return ;;
      esac
    fi
    if app_alive; then misses=0; else misses=$((misses + 1)); fi
    if [[ "$misses" -ge 3 ]]; then WAIT="died"; return; fi
    [[ "$waited" -ge "$limit" ]] && return
    sleep "$POLL_S"
    waited=$((waited + POLL_S))
    [[ "$POLL_S" -gt 0 ]] || waited=$((waited + 1))
  done
}

pull_report() { # local file name; prints the name or '-'
  local r
  r="$(latest_report)"
  if [[ -n "$r" ]] && a pull "$r" "$GDIR/reports/$1" >/dev/null 2>&1; then
    echo "$1"
  else
    echo "-"
  fi
}

# One runner launch: launch, wait, pull, record.
run_once() { # attempt case timeout
  launch_runner
  wait_outcome "$3"
  record "$1" "$2" "$WAIT" "$(pull_report "$1-$2.json")"
}

# Runner status string, read from the accessibility tree.
runner_status() {
  ash "uiautomator dump /sdcard/s25-window.xml >/dev/null 2>&1; cat /sdcard/s25-window.xml" |
    tr '>' '\n' | grep 'bench-runner-screen-status' |
    sed -n 's/.*content-desc="\([^"]*\)".*/\1/p' | head -n 1 || true
}

model_path() { # filename
  ash "run-as $APP_ID find files/models -type f -name $1" |
    awk '/^files\/models\// && !found {print; found=1}'
}

device_sha() { # filename; prints sha256 or nothing
  local p
  p="$(model_path "$1")"
  if [[ -n "$p" ]]; then
    ash "run-as $APP_ID sha256sum $p" | awk '{ print $1 }'
    return
  fi
  # Android 11+ stores downloads in shared storage. The shell can hash
  # them even when run-as cannot traverse that mount. Keep this read-only
  # fallback out of model_path: destructive test cases stay private.
  ash "find /sdcard/Download/Mimir/models/hf -type f -name $1 -exec sha256sum {} \\;" |
    awk 'length($1) == 64 && $1 ~ /^[0-9a-f]+$/ {hash=$1; count++} END {if (count == 1) print hash}'
}

gate_begin() {
  GATE="$1"
  GDIR="$OUT/gates/$GATE"
  mkdir -p "$GDIR/reports"
  : >"$GDIR/attempts.tsv"
  a logcat -b crash -c >/dev/null 2>&1 || true
  echo "== $GATE"
}

gate_end() {
  stop_app
  # Only this app's crashes are kept: the evidence may be uploaded.
  { a logcat -b crash -d -v threadtime 2>/dev/null || true; } |
    s25 crash-log --app "$APP_ID" --out "$GDIR/crash.log" ||
    : >"$GDIR/crash.log"
}

# ---------------------------------------------------------------- gates

gate_models() {
  push_config models
  run_once 1 provision "$DOWNLOAD_TIMEOUT_S"
  local key file sha size n=1
  while IFS="$(printf '\t')" read -r key file sha size; do
    n=$((n + 1))
    record "$n" "model:$key" done - "$(device_sha "$file")"
  done < <(s25 models --gates "${GATES// /,}")
}

gate_benchmark() {
  push_config benchmark
  local p
  for p in $(seq 1 "$BENCH_PASSES"); do
    if [[ "$p" -gt 1 ]]; then sleep "$BENCH_COOLDOWN_S"; fi
    run_once "$p" pass "$RUN_TIMEOUT_S"
  done
}

gate_cycles() {
  push_config cycles
  run_once 1 cycles "$RUN_TIMEOUT_S"
}

gate_cold_load() {
  push_config cold-load
  local i
  for i in $(seq 1 "$COLD_LOAD_COUNT"); do
    run_once "$i" cold "$RUN_TIMEOUT_S"
  done
}

gate_download() {
  local key file sha size p i waited status seen
  IFS="$(printf '\t')" read -r key file sha size < <(s25 model download)
  push_config download
  stop_app
  p="$(model_path "$file")"
  [[ -z "$p" ]] || a shell "run-as $APP_ID rm -f $p" >/dev/null 2>&1 || true
  for i in $(seq 1 "$DL_INTERRUPTIONS"); do
    launch_runner
    seen="not-downloading"
    waited=0
    while [[ "$waited" -lt "$DL_START_TIMEOUT_S" ]]; do
      status="$(runner_status)"
      case "$status" in
        downloading:*) seen="downloading"; break ;;
        running:*|complete|error:*) break ;;
      esac
      sleep "$POLL_S"
      waited=$((waited + POLL_S + 1))
    done
    if [[ "$seen" == downloading ]]; then
      sleep $((DL_INTERRUPT_MIN_S + RANDOM % (DL_INTERRUPT_MAX_S - DL_INTERRUPT_MIN_S + 1)))
    fi
    stop_app
    record "$i" interrupt interrupted - - "$seen"
  done
  # Let the download finish, then hash what is on the phone.
  launch_runner
  wait_outcome "$DOWNLOAD_TIMEOUT_S"
  record "$((DL_INTERRUPTIONS + 1))" final "$WAIT" "$(pull_report final.json)" "$(device_sha "$file")"
}

gate_corrupt() {
  local key file sha size p kase n=0 mutated
  IFS="$(printf '\t')" read -r key file sha size < <(s25 model corrupt)
  push_config corrupt
  stop_app
  p="$(model_path "$file")"
  if [[ -z "$p" ]]; then
    echo "$file is not on the phone (the models gate downloads it)" >"$GDIR/skipped"
    return
  fi
  a shell "run-as $APP_ID cp $p $p.s25-orig" >/dev/null
  for kase in $CORRUPT_CASES; do
    n=$((n + 1))
    stop_app
    a shell "run-as $APP_ID cp $p.s25-orig $p" >/dev/null
    case "$kase" in
      truncated) a shell "run-as $APP_ID truncate -s $((size / 2)) $p" ;;
      extended) a shell "run-as $APP_ID truncate -s $((size + 4096)) $p" ;;
      header) a shell "run-as $APP_ID dd if=/dev/zero of=$p bs=4 count=1 conv=notrunc" ;;
      flipped) a shell "run-as $APP_ID dd if=/dev/urandom of=$p bs=64 seek=$((size / 128)) count=1 conv=notrunc" ;;
    esac >/dev/null 2>&1 || true
    mutated="$(device_sha "$file")"
    launch_runner
    wait_outcome "$RUN_TIMEOUT_S"
    record "$n" "$kase" "$WAIT" "$(pull_report "$n-$kase.json")" "$(device_sha "$file")" "mutated=${mutated:-none}"
  done
  stop_app
  p="$(model_path "$file")"
  [[ -n "$p" ]] || p="$(dirname "$(ash "run-as $APP_ID find files/models -name $file.s25-orig" | head -n 1)")/$file"
  a shell "run-as $APP_ID cp $p.s25-orig $p" >/dev/null 2>&1 || true
  a shell "run-as $APP_ID rm -f $p.s25-orig" >/dev/null 2>&1 || true
}

bring_to_front() {
  a shell "monkey -p $APP_ID -c android.intent.category.LAUNCHER 1" >/dev/null 2>&1 || true
}

wait_rows() { # count timeout_s
  local waited=0
  while [[ "$(row_count)" -lt "$1" && "$waited" -lt "$2" ]]; do
    app_alive || return 1
    sleep "$POLL_S"
    waited=$((waited + POLL_S + 1))
  done
  [[ "$(row_count)" -ge "$1" ]]
}

gate_lifecycle() {
  push_config lifecycle
  launch_runner
  if wait_rows 1 "$RUN_TIMEOUT_S"; then
    a shell input keyevent KEYCODE_HOME >/dev/null 2>&1 || true
    sleep "$LIFECYCLE_PAUSE_S"
    bring_to_front
    if app_alive; then record 1 background done; else record 1 background failed - - "app gone after background"; fi
  else
    record 1 background failed - - "no row before the step"
  fi
  if wait_rows 3 "$RUN_TIMEOUT_S"; then
    a shell input keyevent KEYCODE_SLEEP >/dev/null 2>&1 || true
    sleep "$LIFECYCLE_PAUSE_S"
    a shell input keyevent KEYCODE_WAKEUP >/dev/null 2>&1 || true
    a shell wm dismiss-keyguard >/dev/null 2>&1 || true
    bring_to_front
    if app_alive; then record 2 screen-off done; else record 2 screen-off failed - - "app gone after screen-off"; fi
  else
    record 2 screen-off failed - - "fewer than 3 rows before the step"
  fi
  wait_outcome "$RUN_TIMEOUT_S"
  record 3 run "$WAIT" "$(pull_report 3-run.json)"
}

app_uid() {
  ash pm list packages -U "$APP_ID" |
    awk -v pkg="package:$APP_ID" '$1 == pkg { sub(/^uid:/, "", $2); sub(/,.*/, "", $2); print $2 }'
}

airplane_mode() { ash settings get global airplane_mode_on; }

# Only this app's rows are kept (column 8 is the uid): the evidence may be
# uploaded. The table headers and the end mark prove that the phone answered.
sample_sockets() { # step uid
  echo "@@sample $1 $(airplane_mode)"
  ash 'for t in tcp tcp6 udp udp6; do echo "@@table $t"; cat /proc/net/$t; done; echo @@end' |
    awk -v uid="$2" '/^@@/ || $1 == "sl" || $8 == uid'
}

offline_task() { # step
  case "$1" in
    chat) echo "Load a chat model, ask a question and wait for the answer." ;;
    document-chat) echo "Ask a question about an added document and open a source of the answer." ;;
    speech-to-text) echo "Dictate a message with the microphone." ;;
    text-to-speech) echo "Let the app read an answer aloud." ;;
    api) echo "Start the local API server and send it a chat request over 'adb forward' (e2e/README.md)." ;;
  esac
}

# Guided: a person uses each feature while the app's sockets are sampled.
gate_offline() {
  local uid step answer sampler n=0
  echo "Install the chat, search and speech models and add a document first."
  echo "Then turn airplane mode on and keep adb connected (USB, or Wi-Fi turned on again)."
  echo "Press Enter when ready."
  if ! IFS= read -r answer; then
    echo "needs a person at the terminal" >"$GDIR/skipped"
    return
  fi
  if [[ "$(airplane_mode)" != 1 ]]; then
    echo "airplane mode is off, or adb lost the phone" >"$GDIR/skipped"
    return
  fi
  uid="$(app_uid)"
  if [[ ! "$uid" =~ ^[0-9]+$ ]]; then
    echo "the phone did not name the app's uid" >"$GDIR/skipped"
    return
  fi
  : >"$GDIR/sockets.log"
  # A cold start, so nothing loaded online is left in memory.
  stop_app
  bring_to_front
  for step in $OFFLINE_STEPS; do
    n=$((n + 1))
    echo "-- $step: $(offline_task "$step")"
    echo "Did it work? Type y or n when it is done."
    : >"$GDIR/sampling"
    (
      taken=0
      while [[ -e "$GDIR/sampling" || "$taken" -lt "$OFFLINE_MIN_SAMPLES" ]]; do
        sample_sockets "$step" "$uid" >>"$GDIR/sockets.log"
        taken=$((taken + 1))
        sleep "$OFFLINE_INTERVAL_S"
      done
    ) &
    sampler=$!
    IFS= read -r answer || answer=""
    rm -f "$GDIR/sampling"
    wait "$sampler"
    if ! app_alive; then
      record "$n" "$step" died
    elif [[ "$answer" == [yY]* ]]; then
      record "$n" "$step" done
    else
      record "$n" "$step" failed
    fi
  done
  echo "Offline gate done: airplane mode can go off."
}

for g in $GATES; do
  gate_begin "$g"
  case "$g" in
    download) gate_download ;;
    models) gate_models ;;
    benchmark) gate_benchmark ;;
    cycles) gate_cycles ;;
    cold-load) gate_cold_load ;;
    corrupt) gate_corrupt ;;
    lifecycle) gate_lifecycle ;;
    offline) gate_offline ;;
  esac
  gate_end
done

echo "FINISHED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)" >>"$OUT/run.env"

set +e
s25 report --in "$OUT" --baseline "$BASELINE"
STATUS=$?
set -e
echo "Report: $OUT/report.md"
exit "$STATUS"
