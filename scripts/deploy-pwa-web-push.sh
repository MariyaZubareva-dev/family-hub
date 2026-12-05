#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
compose=(docker compose --env-file .env.production -f docker-compose.prod.yml)
"${compose[@]}" config --quiet
"${compose[@]}" ps --status running --services | grep -Fx postgres > /dev/null

COMPOSE_PARALLEL_LIMIT=1 "${compose[@]}" build backend queue scheduler frontend

public_key=false
private_key=false
if grep -Eq '^WEB_PUSH_PUBLIC_KEY=[^[:space:]]+' .env.production; then public_key=true; fi
if grep -Eq '^WEB_PUSH_PRIVATE_KEY=[^[:space:]]+' .env.production; then private_key=true; fi
if [[ "$public_key" != "$private_key" ]]; then
    echo 'В .env.production заполнен только один ключ VAPID. Нужна полная существующая пара.' >&2
    exit 1
fi

if [[ "$public_key" == false ]]; then
    umask 077
    env_tmp=$(mktemp .env.production.web-push.XXXXXX)
    trap 'rm -f -- "$env_tmp"' EXIT
    sed -E '/^WEB_PUSH_(PUBLIC|PRIVATE)_KEY=/d' .env.production > "$env_tmp"
    printf '\n' >> "$env_tmp"
    "${compose[@]}" run --rm --no-deps -T backend node web-push/send.mjs generate-env >> "$env_tmp"
    grep -Eq '^WEB_PUSH_PUBLIC_KEY=[a-zA-Z0-9_-]{87}$' "$env_tmp"
    grep -Eq '^WEB_PUSH_PRIVATE_KEY=[a-zA-Z0-9_-]{43}$' "$env_tmp"
    mv -- "$env_tmp" .env.production
    trap - EXIT
fi

if [[ -x /usr/local/sbin/family-hub-backup ]]; then
    /usr/local/sbin/family-hub-backup
fi

"${compose[@]}" run --rm --no-deps -T backend php artisan migrate --force
"${compose[@]}" up -d --wait --no-deps backend
"${compose[@]}" up -d --no-deps queue scheduler frontend
"${compose[@]}" up -d --no-deps --force-recreate backend-nginx
"${compose[@]}" exec -T backend php artisan migrate:status | grep create_web_push_subscriptions
curl --fail --silent --show-error --retry 5 --retry-delay 2 https://teamportal.ru/api/v1/health
printf '\n'
