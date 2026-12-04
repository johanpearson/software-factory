#!/usr/bin/env bash
# First-time local setup: install, .env, database, operator login. Safe to re-run.
# Not automated on purpose: Claude sign-in, GitHub tokens, the authenticator app, worker enrolment.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

pnpm install
[ -f .env ] || { cp .env.example .env; echo "bootstrap: created .env from .env.example"; }

pnpm db:up
# Wait for the healthcheck, then migrate.
docker compose up -d --wait postgres
pnpm db:migrate

if grep -qE "^OPERATOR_PASSWORD_HASH=" .env && grep -qE "^OPERATOR_TOTP_SECRET=" .env; then
  echo "bootstrap: operator login already in .env, leaving it alone"
else
  # tee keeps the password prompt interactive. The capture holds secrets, so it is
  # private and deleted on exit.
  umask 077
  out="$(mktemp)"; trap 'rm -f "$out"' EXIT
  pnpm --filter @factory/api auth:setup | tee "$out"
  grep -E "^OPERATOR_(PASSWORD_HASH|TOTP_SECRET)=" "$out" >> .env \
    || { echo "bootstrap: no login values captured; .env unchanged" >&2; exit 1; }
  echo "bootstrap: wrote OPERATOR_* to .env. Add the TOTP secret above to your authenticator app."
fi

echo; echo "Still manual:"; bash scripts/doctor.sh || true
