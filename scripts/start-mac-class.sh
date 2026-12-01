#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
case "${1:-cloudflare}" in
  cloudflare) tunnel=(cloudflared tunnel --url http://127.0.0.1:8787) ;;
  ngrok) tunnel=(ngrok http http://127.0.0.1:8787) ;;
  *) printf '사용법: bash scripts/start-mac-class.sh [cloudflare|ngrok]\n' >&2; exit 2 ;;
esac

for command in node npm gcloud "${tunnel[0]}" caffeinate curl open; do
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

if curl --silent --max-time 2 http://127.0.0.1:8788/ >/dev/null; then
  printf '포트 8788을 사용 중인 서버가 있습니다. 기존 교수자 서버를 먼저 종료해 주세요.\n' >&2
  exit 1
fi

npm --prefix functions ci --omit=dev --ignore-scripts
bash scripts/fetch-model.sh
bash scripts/start-mac-admin.sh --prepare

pids=()
cleanup() {
  if [ "${#pids[@]}" -gt 0 ]; then
    kill "${pids[@]}" 2>/dev/null || true
    wait "${pids[@]}" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

caffeinate -is &
pids+=("$!")
node functions/standalone.cjs &
game_pid=$!
pids+=("$game_pid")
node functions/mac-admin.cjs &
admin_pid=$!
pids+=("$admin_pid")

curl --fail --silent --show-error --retry 5 --retry-connrefused --retry-delay 1 \
  "http://$GAME_BIND_HOST:$PORT/healthz" >/dev/null
admin_url='http://127.0.0.1:8788/'
curl --fail --silent --show-error --retry 5 --retry-connrefused --retry-delay 1 "$admin_url" >/dev/null
if [ "${1:-cloudflare}" = ngrok ]; then
  tunnel+=(--log=stdout)
fi
"${tunnel[@]}" &
tunnel_pid=$!
pids+=("$tunnel_pid")

printf '\n프로젝터 화면 %s#/display\n학생 주소 https://grainsize.github.io/matsci-hidden-word/\n수업이 끝나면 이 터미널에서 Ctrl+C를 누르세요.\n' "$admin_url"
open "${admin_url}#/display" || true
while kill -0 "$game_pid" 2>/dev/null && kill -0 "$admin_pid" 2>/dev/null && kill -0 "$tunnel_pid" 2>/dev/null; do
  sleep 1
done
printf '수업 서비스가 종료됐습니다. 위 로그를 확인해 주세요.\n' >&2
exit 1
