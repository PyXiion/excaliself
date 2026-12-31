#!/bin/sh
# Local source build. This script deliberately binds only to IPv4 loopback.
set -eu
cd "$(dirname "$0")/.."
port=${EXCALISELF_LOCAL_PORT:-3000}
case "$port" in
  ''|*[!0-9]*) echo "EXCALISELF_LOCAL_PORT must be a TCP port" >&2; exit 1 ;;
esac
if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
  echo "EXCALISELF_LOCAL_PORT must be between 1 and 65535" >&2
  exit 1
fi

export EXCALISELF_PORT="127.0.0.1:$port"
export BASE_URL="http://127.0.0.1:$port"
if [ ! -e .env ]; then
  # Generate both values first. Never truncate an existing configuration.
  password=$(openssl rand -hex 24)
  secret=$(openssl rand -hex 32)
  (
    umask 077
    set -C
    printf '%s\n' "POSTGRES_PASSWORD=$password" "BETTER_AUTH_SECRET=$secret" \
      "BASE_URL=$BASE_URL" "EXCALISELF_PORT=$EXCALISELF_PORT" \
      "UPDATE_CHECK=false" "MCP_SERVICE_TOKENS=false" > .env
  )
  unset password secret
fi

set -- -f docker-compose.yaml -f docker-compose.build.yaml
if [ -n "${EXCALISELF_BUILD_CA:-}" ]; then
  set -- "$@" -f docker-compose.ca.yaml
fi
docker compose "$@" up -d --build --wait
printf 'Open %s\n' "$BASE_URL"
