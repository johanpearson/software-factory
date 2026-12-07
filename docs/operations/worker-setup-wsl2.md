# Worker setup on Windows (WSL2)

Sets up the Ubuntu environment where the execution worker and its agent sessions will run ([ADR 0008](../decisions/0008-worker-in-wsl2.md)). Takes about 20 minutes. You only need to do this once.

**Your starting point (checked 2026-12-02):** WSL 3.0.5 on Windows build 26300, distro `Ubuntu-22.04` (WSL2, default), no `.wslconfig` yet. You also have a second `Ubuntu` distro and Docker Desktop's internal distro. Ignore both; everything below uses `Ubuntu-22.04`.

Commands marked **PowerShell** run on Windows; everything else runs inside Ubuntu. Open Ubuntu with `wsl -d Ubuntu-22.04` or from the Windows Terminal dropdown.

## 1. Turn on mirrored networking (PowerShell)

This lets the worker in WSL reach the factory API on `localhost`, the same way Windows does.

```powershell
@'
[wsl2]
networkingMode=mirrored
'@ | Out-File -Encoding utf8 "$env:USERPROFILE\.wslconfig"
wsl --shutdown
```

Then open Ubuntu again. Check: `ip addr` in Ubuntu should show the same IP addresses as `ipconfig` on Windows.

## 2. Update Ubuntu and install the sandbox dependencies

```bash
sudo apt-get update && sudo apt-get upgrade -y
sudo apt-get install -y bubblewrap socat git curl build-essential ca-certificates
```

`bubblewrap` (filesystem isolation) and `socat` (network proxy) are what Claude Code's sandbox needs on Linux/WSL2.

## 3. Install Node 24 and pnpm

Use nvm, so the Node version can be matched to the factory repo later:

```bash
# Install nvm: copy the current install command from https://github.com/nvm-sh/nvm#installing-and-updating
# then open a new shell and run:
nvm install 24
nvm alias default 24
corepack enable          # provides pnpm
node --version           # v24.x
pnpm --version
```

## 4. Install Claude Code and sign in with your Pro account

```bash
curl -fsSL https://claude.ai/install.sh | bash
claude --version
```

Before signing in, make sure no API credentials are set in this environment. This is what keeps usage on your subscription:

```bash
env | grep -E 'ANTHROPIC_|CLAUDE_CODE_USE_' || echo "clean"
```

It must print `clean`. If anything appears, remove it from `~/.bashrc` or `~/.profile`, and open a new shell.

Then sign in:

```bash
mkdir -p ~/factory/workspaces && cd ~/factory/workspaces
claude
```

Choose the **Claude account (subscription)** login, not the Console/API option. Open the link it prints in your Windows browser and sign in with your Pro account. Inside Claude Code, run `/status`. It should show your Pro subscription as the login method, not an API key.

## 5. Check the sandbox

Still inside that Claude Code session:

1. Run `/sandbox`. The **Dependencies** tab should show everything as available. If it reports "requires WSL2", you are in the wrong distro. If it mentions AppArmor, follow the AppArmor note on the [sandboxing docs page](https://code.claude.com/docs/en/sandboxing).
2. Pick a mode to enable it for this test.
3. Ask Claude: *"Run `curl -sI https://example.com` with Bash."* With an empty domain allow-list, the sandbox should block it or ask you first. Either result means the sandbox is working.

Exit Claude Code afterwards. The worker will generate its own per-job sandbox settings, so nothing you choose here is permanent factory configuration.

## 6. Optional now, needed later

| Step | Needed in | How |
|---|---|---|
| Docker Desktop WSL integration | Phase 5 (containerised test runs) | Docker Desktop → Settings → Resources → WSL integration → enable `Ubuntu-22.04` |
| Git identity for agent commits | Phase 1b | Set it per product repository, not globally: `git -C <repo> config user.name "Software Factory Agent"` and `user.email` to a GitHub `noreply` address. Agent commits then differ from yours in `git log`, and your own email stays out of them. |
| GitHub credentials for the worker | Phase 1b | A fine-grained personal access token limited to factory-managed repos (contents + pull requests). The factory will store it; don't put it in `~/.bashrc` |

## 7. Tell Claude Code when done

Once steps 1–5 work, the Phase 1a spike can verify the remaining assumptions:

- Agent SDK sessions use this Pro login (A2).
- The SDK reports usage per session (A3).
- The sandbox also applies to SDK/headless sessions ([ADR 0008](../decisions/0008-worker-in-wsl2.md)).

## 8. Enrol the worker and start it

The worker needs its own checkout of this repository inside WSL. Do not run it from `/mnt/c/...`: the Windows `node_modules` do not work on Linux, and file access is slow. The launcher refuses to start from there.

**One time, inside Ubuntu:**

```bash
mkdir -p ~/factory && cd ~/factory
git clone https://github.com/johanpearson/software-factory.git   # or: gh auth login, then gh repo clone
cd software-factory && pnpm install --frozen-lockfile

# A git repository for the agent to work in. For the Phase 1a demo a scratch one is enough.
git init ~/factory/repos/demo
git -C ~/factory/repos/demo config user.name "Software Factory Agent"
git -C ~/factory/repos/demo config user.email "factory-agent@users.noreply.github.com"
git -C ~/factory/repos/demo commit --allow-empty -m "init"
```

**Get a one-time code (PowerShell, in the Windows checkout).** The API must be running and `.env` must hold the database settings:

```powershell
pnpm --filter @factory/api worker:code
```

The code works once and expires after 15 minutes.

**Enrol (Ubuntu, in the WSL checkout):**

```bash
pnpm --filter @factory/worker enrol --code <code> --repo ~/factory/repos/demo
```

`--repo` must be an absolute path, so write `/home/<you>/factory/repos/demo`. The command saves the worker token to `~/.factory/worker.env`, readable only by you. It prints the worker id, never the token. If the file exists it stops before using the code; pass `--force` to replace it. The API refuses a code it has seen before.

**Start the worker.** From Windows, one command:

```powershell
.scriptsworker-wsl.ps1
```

Or inside Ubuntu, from the WSL checkout: `scripts/worker-wsl.sh`. Stop it with Ctrl+C; it finishes the current job first.

What the launcher does, so you know what to check when it refuses to start:

1. Refuses to run if any `ANTHROPIC_*` or `CLAUDE_CODE_USE_*` variable is set, even an empty one. It prints the names, not the values.
2. Refuses to run from `/mnt/...`.
3. Reads `~/.factory/worker.env`. The file must be mode 600 and hold only the named `FACTORY_*` settings: the four that enrolment writes, plus `FACTORY_INCUBATOR_REPO` and `FACTORY_WORKER_GITHUB_TOKEN` ([incubator setup](incubator-repo.md#4-store-the-tokens)). The script reads it line by line and never runs it.
4. Loads nvm and selects the Node version from `.nvmrc`.
5. Starts the worker with a minimal environment: `PATH`, `HOME`, `USER`, `LANG`, `TERM` and the `FACTORY_*` settings. Nothing else from your shell reaches it.

To replace a worker, create a new code and enrol with `--force`. The old token keeps working until an operator revokes the worker (`POST /workers/:id/revoke`; there is no dashboard page for that yet).

## Troubleshooting

| Symptom | Fix |
|---|---|
| `localhost` from WSL doesn't reach a Windows service | Check `.wslconfig` is in `%USERPROFILE%`, run `wsl --shutdown`, reopen. Windows Firewall may prompt on first use; allow private networks. |
| `claude` not found after install | Open a new shell, or add `~/.local/bin` to `PATH`. |
| `/status` shows an API key | An `ANTHROPIC_API_KEY` is set somewhere (step 4). Unset it, then run `claude logout` and `claude login`. |
| Launcher says `refusing to start: ANTHROPIC_...` | A billing variable is set in WSL (run `env` and look for names starting `ANTHROPIC_` or `CLAUDE_CODE_USE_`). Remove it from `~/.bashrc` or `~/.profile`, and from `WSLENV` on Windows. |
| Worker logs `the API rejected the worker token` | The worker was revoked or the API database was reset. Enrol again with `--force`. |
| Slow file operations | Keep workspaces under `~/` (Linux filesystem), never under `/mnt/c/...`. |
