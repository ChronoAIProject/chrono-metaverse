#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
case "${1:-up}" in
  up)    exec bash infra/dev/up.sh "${@:2}" ;;
  demo)  exec bash infra/dev/up.sh --demo-lobby ;;
  down)  exec bash infra/dev/down.sh ;;
  check) exec node infra/dev/acceptance.mjs "http://127.0.0.1:${METAVERSE_API_PORT:-8080}" ;;
  *)     echo '用法：mise run app-dev [up|demo|check|down]' >&2; exit 2 ;;
esac
