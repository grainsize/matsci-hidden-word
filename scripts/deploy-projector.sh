#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

deployment_dir=$(mktemp -d)
trap 'rm -rf "$deployment_dir"' EXIT

npm ci --ignore-scripts
node scripts/build-mac-admin.cjs --public --outDir "$deployment_dir/public"
node -e 'const fs = require("node:fs"); const {hosting, firestore} = require("./firebase.json"); fs.writeFileSync(process.argv[1], JSON.stringify({firestore, hosting: {...hosting, public: "public"}}))' "$deployment_dir/firebase.json"

cp firestore.rules "$deployment_dir/firestore.rules"

npx -y firebase-tools@latest deploy --only firestore:rules,hosting --project scikey-words --config "$deployment_dir/firebase.json"
curl --fail --silent --show-error --retry 3 --max-time 15 https://scikey-words.web.app/ >/dev/null
printf '%s\n' '수업 게임 https://scikey-words.web.app/'
