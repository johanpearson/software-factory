#!/usr/bin/env bash
# Brings both checkouts up to date after changes land on main: the Windows one (API, dashboard,
# database) and the WSL one the worker runs from. Run it with `pnpm update-all`.
#
#   pnpm update-all                  both checkouts
#   pnpm update-all --only=windows   skip the WSL checkout
#   pnpm update-all --only=wsl       skip the Windows checkout
#
# It never starts or stops anything. The API and the dashboard restart themselves when files
# change (tsx watch, Vite). The worker does not, so the script says when to restart it.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

only="both"
for arg in "$@"; do
  case "$arg" in
    --only=windows|--only=wsl) only="${arg#--only=}" ;;
    *) echo "update: unknown option $arg (use --only=windows or --only=wsl)" >&2; exit 2 ;;
  esac
done

DISTRO="${FACTORY_WSL_DISTRO:-Ubuntu-22.04}"
WSL_DIR="${FACTORY_WSL_DIR:-~/factory/software-factory}"
step() { echo; echo "==> $*"; }
die()  { echo "update: $*" >&2; exit 1; }

# Paths whose change in the WSL checkout means the worker has new code to load.
WORKER_PATHS=(apps/worker packages/contracts packages/secrets ai scripts/worker-wsl.sh)
need_worker_restart=0
env_example_changed=0

touches_worker() {
  local pattern
  pattern="^($(IFS='|'; echo "${WORKER_PATHS[*]}"))"
  grep -qE "$pattern"
}

if [ "$only" != "wsl" ]; then
  step "Windows checkout"
  branch="$(git rev-parse --abbrev-ref HEAD)"
  [ "$branch" = "main" ] || die "this checkout is on '$branch', not main. Switch with: git checkout main"
  [ -z "$(git status --porcelain)" ] || die "there are uncommitted changes. Commit or stash them first"
  before="$(git rev-parse HEAD)"
  git pull --ff-only origin main
  after="$(git rev-parse HEAD)"
  if [ "$before" = "$after" ]; then
    echo "already up to date"
  else
    git --no-pager log --oneline "$before..$after"
    if git diff --name-only "$before" "$after" | grep -qx ".env.example"; then env_example_changed=1; fi
  fi
  pnpm install --frozen-lockfile
  pnpm db:up
  pnpm db:migrate
fi

if [ "$only" != "windows" ]; then
  step "WSL checkout ($DISTRO:$WSL_DIR)"
  command -v wsl.exe >/dev/null || die "wsl.exe not found. Use --only=windows, or run this on the Windows host"
  # `-i` loads nvm from ~/.bashrc. Without it the shell finds the Windows pnpm, which cannot
  # find node. MSYS_NO_PATHCONV stops Git Bash from rewriting the arguments.
  wsl_run() {
    MSYS_NO_PATHCONV=1 wsl.exe -d "$DISTRO" --cd "$WSL_DIR" -- bash -ic "$1" 2>&1 \
      | tr -d '\r' | { grep -v "no job control\|cannot set terminal process group" || true; }
  }
  sha() { wsl_run 'git rev-parse HEAD' | { grep -oE '^[0-9a-f]{40}$' || true; } | tail -1; }
  before="$(sha)"
  [ -n "$before" ] || die "could not read the WSL checkout at $WSL_DIR. Is the path right? (FACTORY_WSL_DIR)"
  wsl_run 'git pull --ff-only origin main && pnpm install --frozen-lockfile' | tail -15
  after="$(sha)"
  if [ "$before" = "$after" ]; then
    echo "already up to date"
  else
    wsl_run "git --no-pager log --oneline $before..$after"
    if wsl_run "git diff --name-only $before $after" | touches_worker; then need_worker_restart=1; fi
  fi
fi

step "Checks"
pnpm run doctor || true

echo
if [ "$only" = "windows" ]; then
  echo "WSL was skipped. If the worker's code changed, run: pnpm update-all --only=wsl"
elif [ "$need_worker_restart" = 1 ]; then
  echo "Restart the worker (Ctrl+C in its window, then: pnpm worker). It has new code."
else
  echo "The worker has no new code. No restart needed."
fi
if [ "$env_example_changed" = 1 ]; then echo ".env.example changed. Compare it with your .env for new settings."; fi
echo "The API and the dashboard reload themselves if 'pnpm dev' is running."
