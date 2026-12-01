#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
case "${1:-cloudflare}" in
  cloudflare) tunnel=(cloudflared tunnel --url http://127.0.0.1:8787) ;;
  ngrok) tunnel=(ngrok http http://127.0.0.1:8787) ;;
  *) printf '사용법: bash scripts/start-mac-class.sh [cloudflare|ngrok]\n' >&2; exit 2 ;;
esac

for command in node npm gcloud "${tunnel[0]}" caffeinate; do
  if ! command -v "$command" >/dev/null 2>&1; then
    printf '필요한 프로그램을 찾을 수 없습니다: %s\n' "$command" >&2
    exit 1
  fi
done

export GOOGLE_CLOUD_PROJECT=scikey-words
export GAME_ORIGIN=https://grainsize.github.io
export GAME_BIND_HOST=127.0.0.1
export PORT=8787
export EMBEDDING_CACHE_DIR="$PWD/.firebase/matsci-model"

if ! gcloud auth application-default print-access-token >/dev/null; then
  printf '먼저 gcloud auth application-default login을 실행해 주세요.\n' >&2
  exit 1
fi

if curl -s --max-time 2 "http://$GAME_BIND_HOST:$PORT/healthz" >/dev/null; then
  printf '포트 %s를 사용 중인 서버가 있습니다. 기존 게임 서버를 먼저 종료해 주세요.\n' "$PORT" >&2
  exit 1
fi

npm --prefix functions ci --omit=dev --ignore-scripts
bash scripts/fetch-model.sh

caffeinate -is &
awake_pid=$!
node functions/standalone.cjs &
server_pid=$!
tunnel_pid=
cleanup() {
  if [ -n "$tunnel_pid" ]; then kill "$tunnel_pid" 2>/dev/null || true; fi
  kill "$server_pid" "$awake_pid" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

curl --fail --silent --show-error --retry 5 --retry-connrefused --retry-delay 1 \
  "http://$GAME_BIND_HOST:$PORT/healthz" >/dev/null
printf '\n아래 화면에서 공개 HTTPS 주소를 확인해 주세요. 이 창은 수업 중 닫지 마세요.\n\n'
if [ "${1:-cloudflare}" = ngrok ]; then
  "${tunnel[@]}" --log=stdout &
else
  "${tunnel[@]}" &
fi
tunnel_pid=$!
wait "$tunnel_pid"
