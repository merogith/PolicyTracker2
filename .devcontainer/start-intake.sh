#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
mkdir -p output/regional-intake
if curl --silent --fail --max-time 2 http://127.0.0.1:8765/api/jobs >/dev/null; then
  exit 0
fi

options=()
if [[ -n "${CODESPACE_NAME:-}" && -n "${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-}" ]]; then
  options+=(--trusted-origin "https://${CODESPACE_NAME}-8765.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}")
fi

nohup .venv-intake/bin/python -m regional.intake "${options[@]}" \
  >output/regional-intake/server.log 2>&1 </dev/null &
