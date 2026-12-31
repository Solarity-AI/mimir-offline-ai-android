#!/usr/bin/env bash
# Builds the debug app and installs it on the connected Android phone.
# Needs Node 22.21 or newer, a JDK, the Android SDK and a phone that allows USB debugging.
# With more than 1 phone connected, choose one: ANDROID_SERIAL=<serial> scripts/install-phone.sh
#
# It never uninstalls an app: that would delete the chats on the phone.
# Bash 3.2 compatible (macOS).
set -euo pipefail
cd "$(dirname "$0")/.."

die() {
  echo "install-phone: $*" >&2
  exit 1
}

sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if command -v adb >/dev/null 2>&1; then
  adb=adb
elif [ -n "$sdk" ] && [ -x "$sdk/platform-tools/adb" ]; then
  adb="$sdk/platform-tools/adb"
else
  die "adb was not found. Install the Android SDK platform-tools and set ANDROID_HOME."
fi

# The build takes minutes, so a missing phone must stop the script before it.
if [ -z "${ANDROID_SERIAL:-}" ]; then
  devices="$("$adb" devices | tr -d '\r' | awk 'NR > 1 && NF >= 2 { print $1, $2 }')"
  ready="$(printf '%s\n' "$devices" | awk '$2 == "device" { print $1 }')"
  case "$(printf '%s' "$ready" | grep -c . || true)" in
    1) ANDROID_SERIAL="$ready" ;;
    0)
      case "$devices" in
        *unauthorized*) die "the phone has not allowed this computer. Unlock it and accept the debugging prompt." ;;
        *) die "no phone is connected. Turn on USB debugging and connect it." ;;
      esac
      ;;
    *) die "more than 1 phone is connected. Set ANDROID_SERIAL to 1 of these:
$ready" ;;
  esac
fi
export ANDROID_SERIAL

abi="$("$adb" shell getprop ro.product.cpu.abi </dev/null | tr -d '\r')" ||
  die "the phone does not answer. Reconnect it and try again."
case "$abi" in
  arm64-v8a | x86_64) ;;
  *) die "Mimir runs on arm64-v8a and x86_64; this phone reports '$abi'." ;;
esac

npx --yes yarn@1.22.22 install --frozen-lockfile
# start.sh installs without the native libraries of llama.rn, and yarn then sees
# nothing left to do. This downloads them only when they are missing.
RNLLAMA_SKIP_POSTINSTALL=0 node node_modules/llama.rn/install/download-native-artifacts.js

(cd android && ./gradlew assembleProdDebug \
  -PrnllamaBuildFromSource=false "-PreactNativeArchitectures=$abi")

if ! output="$("$adb" install -r android/app/build/outputs/apk/prod/debug/app-prod-debug.apk 2>&1)"; then
  echo "$output" >&2
  case "$output" in
    *INSTALL_FAILED_UPDATE_INCOMPATIBLE*)
      die "the Mimir on this phone has another signature, such as a release from GitHub. Only an uninstall makes room for this build, and that deletes its chats and settings. Nothing was changed." ;;
    *INSTALL_FAILED_VERSION_DOWNGRADE*)
      die "the Mimir on this phone is newer than this build. Update your checkout and try again. Nothing was changed." ;;
    *) die "the install failed." ;;
  esac
fi

echo "OK: Mimir is installed on $ANDROID_SERIAL"
