#!/usr/bin/env bash
# Starts the factory worker inside WSL2 with an explicit, minimal environment.
# From Windows use scripts/worker-wsl.ps1. Setup: docs/operations/worker-setup-wsl2.md.
#
# Why a script: a non-interactive shell does not load nvm, so `node` is missing; and the
# worker must never inherit billing-override variables (ADR 0001), so it gets an allow-list.
set -euo pipefail

ENV_FILE="${FACTORY_WORKER_ENV_FILE:-$HOME/.factory/worker.env}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
die() { echo "worker-wsl: $*" >&2; exit 1; }

# 1. Billing overrides. The worker refuses them too (subscription-guard.ts); failing here
#    names the problem before anything else runs. Names only: values may be keys.
overrides="$(env | cut -d= -f1 | grep -E '^(ANTHROPIC_|CLAUDE_CODE_USE_)' | sort | paste -sd, - || true)"
[ -z "$overrides" ] || die "refusing to start: $overrides would switch Claude Code to metered billing. Unset them (check ~/.bashrc, ~/.profile and WSLENV)."

# 2. Run from the Linux filesystem; a checkout under /mnt/c has Windows-built node_modules and is slow.
case "$REPO_ROOT" in /mnt/*) die "run the worker from a checkout inside WSL (for example ~/factory/software-factory), not $REPO_ROOT" ;; esac

# 3. Credentials come from one file that only you can read.
[ -f "$ENV_FILE" ] || die "$ENV_FILE not found. Enrol first: docs/operations/worker-setup-wsl2.md#8-enrol-the-worker-and-start-it"
mode="$(stat -c %a "$ENV_FILE")"
[ $(( 8#$mode & 8#077 )) -eq 0 ] || die "$ENV_FILE is readable by others (mode $mode). Run: chmod 600 $ENV_FILE"

# Parsed, never sourced: a line in this file must not be able to run anything.
factory_env=()
line_no=0
while IFS= read -r line || [ -n "$line" ]; do
  line_no=$((line_no + 1))
  line="${line%$'\r'}"
  case "$line" in ''|'#'*) continue ;; esac
  if [[ "$line" =~ ^(FACTORY_API_URL|FACTORY_WORKER_TOKEN|FACTORY_REPO_DIR|FACTORY_WORKSPACES_DIR|FACTORY_INCUBATOR_REPO|FACTORY_WORKER_GITHUB_TOKEN)=(.+)$ ]]; then
    factory_env+=("${BASH_REMATCH[1]}=${BASH_REMATCH[2]}")
  else
    die "$ENV_FILE line $line_no is not an allowed KEY=value setting"
  fi
done < "$ENV_FILE"
printf '%s\n' "${factory_env[@]}" | grep -q '^FACTORY_WORKER_TOKEN=' || die "$ENV_FILE has no FACTORY_WORKER_TOKEN"

# 4. nvm. Its script is not written for `set -u`.
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
[ -s "$NVM_DIR/nvm.sh" ] || die "nvm not found at $NVM_DIR (worker-setup-wsl2.md step 3)"
set +u
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh"
(cd "$REPO_ROOT" && nvm use --silent) >/dev/null 2>&1 || nvm use --silent 24 >/dev/null 2>&1 || { set -u; die "could not select Node 24 with nvm"; }
set -u
command -v node >/dev/null || die "node not found after loading nvm"

# 5. The allow-list. ~/.local/bin is where the Claude Code installer puts `claude`.
node_bin="$(dirname "$(command -v node)")"
minimal_env=(
  "PATH=$node_bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
  "HOME=$HOME"
  "USER=${USER:-$(id -un)}"
  "LANG=${LANG:-C.UTF-8}"
  "TERM=${TERM:-dumb}"
)

if [ "${FACTORY_WORKER_DRY_RUN:-}" = "1" ]; then
  # For tests: show what would run, with the token hidden.
  printf '%s\n' "${minimal_env[@]}" "${factory_env[@]}" | sed -E 's/^(FACTORY_WORKER_TOKEN|FACTORY_WORKER_GITHUB_TOKEN)=.*/\1=<hidden>/'
  echo "cwd=$REPO_ROOT"
  exit 0
fi

cd "$REPO_ROOT"
exec env -i "${minimal_env[@]}" "${factory_env[@]}" pnpm --filter @factory/worker start
