#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export GOOGLE_CLOUD_PROJECT=scikey-words
if [ ! -s .firebase/mac-admin.json ]; then
  export MATSCI_ADMIN_UID="${1:-}"
  read -rsp '교수자 코드 5자리 (화면에 표시되지 않음): ' MATSCI_ADMIN_CODE
  echo
  export MATSCI_ADMIN_CODE
  node scripts/setup-mac-admin.cjs
  unset MATSCI_ADMIN_CODE
fi
npm ci
node scripts/build-mac-admin.cjs
node functions/mac-admin.cjs
