#!/usr/bin/env bash
# Read-only checks for the local setup. Changes nothing. Exits 1 if a required check fails.
cd "$(dirname "${BASH_SOURCE[0]}")/.."
fail=0
ok()   { echo "  ok    $*"; }
bad()  { echo "  FAIL  $*"; fail=1; }
warn() { echo "  todo  $*"; }

command -v node >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 24 ] \
  && ok "Node $(node -v)" || bad "Node 24 or newer is required"
command -v pnpm >/dev/null && ok "pnpm $(pnpm -v)" || bad "pnpm is missing"
docker info >/dev/null 2>&1 && ok "Docker is running" || bad "Docker is not running"

if [ -f .env ]; then
  ok ".env exists"
  grep -qE "^OPERATOR_PASSWORD_HASH=" .env && grep -qE "^OPERATOR_TOTP_SECRET=" .env \
    && ok "operator login is configured" || bad "OPERATOR_* missing in .env (pnpm --filter @factory/api auth:setup)"
else
  bad ".env is missing (pnpm bootstrap creates it)"
fi

# Names only: values may be keys. The worker refuses these (ADR 0001).
overrides="$(env | cut -d= -f1 | grep -E '^(ANTHROPIC_|CLAUDE_CODE_USE_)' | paste -sd, - || true)"
[ -z "$overrides" ] && ok "no billing-override variables" || bad "set in this shell: $overrides"

# The worker runs in WSL, so its enrolment file is in the WSL home, not this one.
enrolled=0
[ -f "$HOME/.factory/worker.env" ] && enrolled=1
if [ "$enrolled" = 0 ] && command -v wsl.exe >/dev/null; then
  MSYS_NO_PATHCONV=1 wsl.exe -d "${FACTORY_WSL_DISTRO:-Ubuntu-22.04}" -- sh -c 'test -f "$HOME/.factory/worker.env"' \
    >/dev/null 2>&1 && enrolled=1
fi
[ "$enrolled" = 1 ] && ok "worker is enrolled" \
  || warn "worker not enrolled (pnpm --filter @factory/api worker:code, then enrol in WSL)"
grep -qE "^GITHUB_TOKEN=.+" .env 2>/dev/null && ok "GITHUB_TOKEN set" || warn "GITHUB_TOKEN not set (needed from #47)"
exit $fail
