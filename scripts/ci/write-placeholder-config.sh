#!/usr/bin/env bash
# Kept so existing build steps can still call it. The fork needs no build
# config: it applies no Firebase plugin (no google-services.json) and its app
# reads no .env keys. No real keys exist in this repository or its CI.
set -euo pipefail
echo "no build config needed"
