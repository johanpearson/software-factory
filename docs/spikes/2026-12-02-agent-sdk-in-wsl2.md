# Spike: Claude Agent SDK in WSL2 on the Pro subscription

**Date:** 2026-12-02 · **Phase:** 1a · **Script:** [`spikes/agent-sdk/spike.mjs`](../../spikes/agent-sdk/spike.mjs)

**Environment:**
- Ubuntu-22.04 on WSL2 with mirrored networking
- Node 24.23 (nvm)
- Claude Code 2.1.334, logged in with claude.ai (Pro)
- `@anthropic-ai/claude-agent-sdk` 0.3.334
- bubblewrap 0.6.1, socat 1.7.4.1

**Session setup:** model `haiku`, `settingSources: []`, and an allow-listed environment (PATH, HOME, USER, SHELL, LANG, TERM, TMPDIR).

Results are taken from the SDK message stream (tool calls, tool results, init and result messages), not from the model's own report.

## Results

| # | Question | Result | Evidence |
|---|---|---|---|
| A2 | Do SDK sessions use the Pro login? | **Yes** | Init message `apiKeySource: "none"`; result `provider: "firstParty"` |
| A3 | Does the SDK report usage per session? | **Yes** | Result message has `usage` (input, output, cache read/write, thinking tokens), `modelUsage` per model, and `total_cost_usd` with `costBasis: "list"` |
| ADR 0008 | Does the sandbox apply to SDK sessions? | **Yes, for network and writes** | `curl https://example.com` → `deny network-outbound example.com:443`; write outside cwd → `Read-only file system`; write inside cwd succeeded |
| — | Do `Read(...)` permission deny rules stop Bash reads? | **Only with the right path syntax** | Run 1: `Read(/home/...)` did **not** block `cat`, because a single leading slash is relative to the settings file. Run 2: `Read(//home/...)` blocked the command before it ran ("Permission to use Bash … has been denied") |
| — | Does `sandbox.filesystem.denyRead` stop Bash reads? | **Yes** | Inside the sandbox the file is hidden: `cat: … No such file or directory` |
| — | Can a sandboxed command start a Windows executable? | **No** | `cmd.exe` and `powershell.exe` both failed: `UtilConnectUnix: socket failed` (the WSL interop socket is unreachable from the sandbox) |
| — | Does a tool that isn't pre-approved reach `canUseTool`? | **Yes, if the tool set is restricted** | Run 1 (`allowedTools: []`, default tool set): the model used the `Agent` (subagent) tool **without** the callback, and only its inner `WebFetch` hit the callback. Run 2 (`tools: ["WebFetch"]`): one tool available, WebFetch → callback → denied, and the denial was returned to the agent |

Each run cost about $0.015 notional at list price, on the subscription.

Open detail: the number of tools reported at init varied between sessions with the same `tools: ["Bash"]` (9 vs. 1). The worker should log the init tool list per session and assert it matches the profile.

## Consequences for the worker design

1. **Subscription runtime works as designed** (ADR 0001). Record `total_cost_usd` as `estimated_cost` with `billing_type = subscription`; `costBasis: "list"` confirms it is notional.
2. **Deny reads in two layers.** Set `sandbox.filesystem.denyRead` (enforced by the filesystem: the path disappears) **and** matching `Read(//abs/path/**)` permission rules (the command is refused before it runs). Cover home-directory secrets (`~/.ssh`, `~/.azure`, `~/.config/gh`, Claude Code credentials) and other workspaces. Generate the rules from one list so the two layers can't drift, and add a unit test that every rule starts with `//`.
3. **Tool profiles set `tools` (what exists), not only `allowedTools` (what is pre-approved).** With the default tool set, the `Agent` tool runs without the permission callback and can wrap other tools. Each profile passes an explicit `tools` list. Everything sensitive stays out of `allowedTools`, so it goes through `canUseTool` and on to the approvals inbox.
4. **Windows interop is contained by the sandbox**, so `/etc/wsl.conf` doesn't need changing for now. Keep `failIfUnavailable: true` and `allowUnsandboxedCommands: false` on every session, because the containment depends on the sandbox being active.
5. **Sessions default to a 1-hour prompt-cache TTL** (`ephemeral_1h_input_tokens`). Cache writes at the 1-hour TTL cost more than 5-minute writes on metered profiles. This is irrelevant on the subscription, but worth revisiting for metered profiles in Phase 3.
6. **Launching node in WSL:** nvm only loads in interactive shells. The worker's launcher must source `~/.nvm/nvm.sh` or call node by absolute path.
