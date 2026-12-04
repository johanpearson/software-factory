#!/usr/bin/env bash
# Resets the local dev database: drops the Postgres volume, starts it again, migrates.
#
# Why drop the volume: append-only triggers block deleting rows, so the only clean
# slate is a new volume. Everything in the dev database is lost, including the
# worker enrolment; enrol the worker again afterwards (docs/operations/local-dashboard.md).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"
die() { echo "db-reset: $*" >&2; exit 1; }

# Read DATABASE_URL from the environment first, then .env, as db:migrate does.
url="${DATABASE_URL:-}"
if [ -z "$url" ] && [ -f .env ]; then
  url="$(grep -E '^DATABASE_URL=' .env | tail -n1 | cut -d= -f2- | tr -d '"' || true)"
fi
[ -n "$url" ] || die "DATABASE_URL is not set (environment or .env)"

# Host is what follows the last '@' and ends at ':', '/' or '?'.
host="${url##*@}"; host="${host%%[:/?]*}"
case "$host" in
  localhost|127.0.0.1|'[::1]') ;;
  *) die "refusing to reset: database host is '$host', not localhost" ;;
esac

echo "This deletes ALL data in the local factory database ($host) and its Docker volume."
if [ "${1:-}" != "--yes" ]; then
  read -r -p "Type 'reset' to continue: " answer
  [ "$answer" = "reset" ] || die "cancelled"
fi

docker compose down --volumes
docker compose up -d --wait postgres
pnpm db:migrate
echo "Done. Enrol the worker again: pnpm --filter @factory/api worker:code, then pnpm --filter @factory/worker enrol (in WSL)."
