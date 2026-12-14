#!/usr/bin/env bash
# Writes placeholder build config for CI builds of the fork: a dummy
# google-services.json (the Firebase plugin is still applied until the
# upstream cloud services are removed) and a .env without real endpoints.
# No real keys exist in this repository or its CI.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
APP_ID="$(sed -n 's/^[[:space:]]*applicationId[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT/android/app/build.gradle" | head -1)"
[ -n "$APP_ID" ] || { echo "could not read applicationId from android/app/build.gradle" >&2; exit 1; }

clients=""
for id in "$APP_ID" "$APP_ID.e2e"; do
  [ -n "$clients" ] && clients="$clients,"
  clients="$clients{\"client_info\":{\"mobilesdk_app_id\":\"1:000000000000:android:0000000000000000\",\"android_client_info\":{\"package_name\":\"$id\"}},\"api_key\":[{\"current_key\":\"placeholder-not-a-key\"}]}"
done
cat > "$ROOT/android/app/google-services.json" <<JSON
{"project_info":{"project_number":"000000000000","project_id":"placeholder-ci","storage_bucket":"placeholder-ci.appspot.com"},"client":[$clients]}
JSON

if [ ! -f "$ROOT/.env" ]; then
  cat > "$ROOT/.env" <<'ENV'
FIREBASE_FUNCTIONS_URL=https://placeholder.invalid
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
echo "placeholder config written for $APP_ID"
