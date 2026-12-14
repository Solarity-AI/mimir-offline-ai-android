#!/usr/bin/env bash
# Writes placeholder build config for CI builds of the fork: a .env without
# real endpoints. The fork applies no Firebase plugin, so no
# google-services.json is needed. No real keys exist in this repository or
# its CI.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

if [ ! -f "$ROOT/.env" ]; then
  cat > "$ROOT/.env" <<'ENV'
SUPABASE_URL=https://placeholder.invalid
SUPABASE_ANON_KEY=placeholder-not-a-key
PALSHUB_API_BASE_URL=https://placeholder.invalid
APP_URL=pocketpal://app
ENABLE_PALSHUB_INTEGRATION=true
ENABLE_AUTHENTICATION=true
ENABLE_OFFLINE_MODE=true
GOOGLE_IOS_CLIENT_ID=placeholder.apps.googleusercontent.com
GOOGLE_WEB_CLIENT_ID=placeholder.apps.googleusercontent.com
ENV
fi
echo "placeholder config written"
