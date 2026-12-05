#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
compose=(docker compose --env-file .env.production -f docker-compose.prod.yml)
"${compose[@]}" config --quiet
"${compose[@]}" ps --status running --services | grep -Fx postgres > /dev/null

if ! grep -Eq '^REALTIME_SECRET=[^[:space:]]+' .env.production; then
    umask 077
    env_tmp=$(mktemp .env.production.realtime.XXXXXX)
    trap 'rm -f -- "$env_tmp"' EXIT
    sed '/^REALTIME_SECRET=/d' .env.production > "$env_tmp"
    printf '\nREALTIME_SECRET=%s\n' "$(openssl rand -hex 32)" >> "$env_tmp"
    grep -Eq '^REALTIME_SECRET=[a-f0-9]{64}$' "$env_tmp"
    mv -- "$env_tmp" .env.production
    trap - EXIT
fi

COMPOSE_PARALLEL_LIMIT=1 "${compose[@]}" build backend scheduler frontend realtime
"${compose[@]}" up -d --wait --no-deps realtime
"${compose[@]}" up -d --wait --no-deps backend
"${compose[@]}" up -d --no-deps scheduler frontend
"${compose[@]}" up -d --no-deps --force-recreate backend-nginx caddy
curl --fail --silent --show-error --retry 5 --retry-delay 2 https://teamportal.ru/api/v1/health
printf '\n'
