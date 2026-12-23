#!/usr/bin/env bash
# Puts ccache, a cache for compiled C++ files, on the runner's disk and turns it
# on for the CMake builds of the steps after it.
#
# Every checkout wipes the native build folders, so each Android build compiled
# the same C++ again. Keeping those folders is not safe: ninja trusts file
# dates, and yarn keeps the dates from when it downloaded a package, so a
# changed package can look older than the code built from the one before.
# ccache finds a compiled file by a hash of its source, headers, flags and
# compiler instead. At CCACHE_MAXSIZE it removes the files unused the longest.
#
# A missing cache never fails a build: on a host with no pinned download here,
# or when the download or its checksum fails, this sets nothing and the build
# compiles everything itself.
#
# Override: CCACHE_DOWNLOAD_FOLDER (the address the archive is under).
set -euo pipefail

VERSION=4.14.4
FOLDER="${RUNNER_TOOL_CACHE:-$HOME/.cache}/ccache/$VERSION"

if [ ! -x "$FOLDER/ccache" ]; then
  case "$(uname -s)" in
    Darwin)
      ARCHIVE="ccache-$VERSION-darwin.tar.gz"
      SHA256=de1429cbcd37d761c5b01153aa99f6f7df7b9a6796d0bd6661bea72782954c72
      ;;
    *)
      echo "No pinned ccache for this host; building without it."
      exit 0
      ;;
  esac
  FROM="${CCACHE_DOWNLOAD_FOLDER:-https://github.com/ccache/ccache/releases/download/v$VERSION}"
  UNPACK="$(mktemp -d "${RUNNER_TEMP:-/tmp}/ccache.XXXXXX")"
  if ! curl --fail --silent --show-error --location --retry 5 --max-time 120 \
    --output "$UNPACK/$ARCHIVE" "$FROM/$ARCHIVE" ||
    ! echo "$SHA256  $UNPACK/$ARCHIVE" | shasum -a 256 --check --status ||
    ! tar -xzf "$UNPACK/$ARCHIVE" -C "$UNPACK" --strip-components=1; then
    echo "::warning::ccache $VERSION could not be downloaded and checked; building without it."
    exit 0
  fi
  # Moved into place last, so a stopped job never leaves half a file there.
  mkdir -p "$FOLDER"
  mv "$UNPACK/ccache" "$FOLDER/ccache"
fi

{
  echo "CMAKE_C_COMPILER_LAUNCHER=$FOLDER/ccache"
  echo "CMAKE_CXX_COMPILER_LAUNCHER=$FOLDER/ccache"
  echo "CCACHE_DIR=$HOME/.cache/ccache"
  echo "CCACHE_MAXSIZE=2G"
  # react-native-reanimated and react-native-worklets use precompiled headers.
  # ccache keeps files built with one only with both of these. Never add
  # CCACHE_BASEDIR or CCACHE_NOHASHDIR to share files between the checkout
  # folders of this host: a precompiled header names the headers of the folder
  # it was built in, so a build could fail on what another job does there.
  echo "CCACHE_SLOPPINESS=pch_defines,time_macros"
  echo "CCACHE_STATSLOG=$RUNNER_TEMP/ccache-stats.log"
} >> "$GITHUB_ENV"
echo "ccache $VERSION is ready."
