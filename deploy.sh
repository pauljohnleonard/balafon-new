#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

npx nx build balafon --configuration=production

if command -v firebase >/dev/null 2>&1; then
  firebase deploy --only hosting --project balafonix
else
  npx --yes firebase-tools deploy --only hosting --project balafonix
fi
