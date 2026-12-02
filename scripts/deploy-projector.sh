#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

deployment_dir=$(mktemp -d)
trap 'rm -rf "$deployment_dir"' EXIT

node scripts/build-mac-admin.cjs --public --outDir "$deployment_dir/public"
node -e 'const fs = require("node:fs"); const {hosting} = require("./firebase.json"); fs.writeFileSync(process.argv[1], JSON.stringify({hosting: {...hosting, public: "public"}}))' "$deployment_dir/firebase.json"

npx -y firebase-tools@latest deploy --only hosting --project scikey-words --config "$deployment_dir/firebase.json"
curl --fail --silent --show-error --retry 3 --max-time 15 https://scikey-words.web.app/ >/dev/null
printf '%s\n' '공용 전광판 https://scikey-words.web.app/'
