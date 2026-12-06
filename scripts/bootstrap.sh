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

has_hash=0; has_totp=0
grep -qE "^OPERATOR_PASSWORD_HASH=" .env && has_hash=1
grep -qE "^OPERATOR_TOTP_SECRET=" .env && has_totp=1
if [ "$has_hash" -ne "$has_totp" ]; then
  # Appending a second pair would duplicate a key and replace the authenticator entry.
  echo "bootstrap: .env has only one of OPERATOR_PASSWORD_HASH and OPERATOR_TOTP_SECRET. Fix it by hand (or remove both and re-run); nothing was changed." >&2
  exit 1
elif [ "$has_hash" -eq 1 ]; then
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
