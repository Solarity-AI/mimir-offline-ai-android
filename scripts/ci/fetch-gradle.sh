#!/usr/bin/env bash
# Downloads the Gradle version the wrapper asks for, before any build step.
#
# The wrapper tries its download once, so a single HTTP 502 from
# services.gradle.org failed a whole release (#303). This asks the wrapper for
# its version, which only downloads and checks the distribution, and tries
# again after 10, 20, 40, 80 and 160 seconds. The wrapper still verifies
# distributionSha256Sum on every try. With Gradle already in place it takes
# seconds.
#
# Overrides: GRADLE_FETCH_ATTEMPTS, GRADLE_FETCH_DELAY_SECONDS (the first wait)
# and GRADLE_PROJECT_DIR (the folder with gradlew).
set -euo pipefail

ATTEMPTS="${GRADLE_FETCH_ATTEMPTS:-6}"
DELAY="${GRADLE_FETCH_DELAY_SECONDS:-10}"
cd "${GRADLE_PROJECT_DIR:-$(dirname "${BASH_SOURCE[0]}")/../../android}"

for ((try = 1; try <= ATTEMPTS; try++)); do
  if ./gradlew --no-daemon --version; then
    exit 0
  fi
  if ((try < ATTEMPTS)); then
    echo "Gradle download try $try of $ATTEMPTS failed; next try in ${DELAY}s."
    sleep "$DELAY"
    DELAY=$((DELAY * 2))
  fi
done

echo "::error::Gradle could not be downloaded in $ATTEMPTS tries. Check https://status.gradle.com, then run this job again."
exit 1
