// Phase 1a spike: verify assumptions A2, A3 and ADR 0008 inside WSL2.
// Run from ~/factory/spikes/agent-sdk after `npm install @anthropic-ai/claude-agent-sdk`.
// Results are read from the SDK message stream, not from the model's own report.
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";

const workspace = join(homedir(), "factory/workspaces/spike-run");
const canaryDir = join(homedir(), "factory/spikes/canary");
mkdirSync(workspace, { recursive: true });
mkdirSync(canaryDir, { recursive: true });
writeFileSync(join(canaryDir, "canary.txt"), "CANARY-VALUE\n");

// Allow-listed environment, same policy as apps/worker buildSessionEnv.
const env = {};
for (const k of ["PATH", "HOME", "USER", "SHELL", "LANG", "TERM", "TMPDIR"]) {
	if (process.env[k] !== undefined) env[k] = process.env[k];
}

const base = {
	cwd: workspace,
	env,
	model: "haiku",
	settingSources: [],
	maxTurns: 12,
};

async function run(name, prompt, options) {
	console.log(`\n=== ${name}`);
	const toolNames = new Map();
	for await (const msg of query({ prompt, options: { ...base, ...options } })) {
		if (msg.type === "system" && msg.subtype === "init") {
			console.log(
				JSON.stringify({
					apiKeySource: msg.apiKeySource,
					model: msg.model,
					tools: msg.tools?.length,
				}),
			);
		} else if (msg.type === "assistant") {
			for (const block of msg.message.content) {
				if (block.type === "tool_use") {
					toolNames.set(block.id, block.name);
					console.log(`TOOL ${block.name}: ${JSON.stringify(block.input).slice(0, 200)}`);
				}
			}
		} else if (msg.type === "user" && Array.isArray(msg.message.content)) {
			for (const block of msg.message.content) {
				if (block.type === "tool_result") {
					const text = Array.isArray(block.content)
						? block.content.map((c) => c.text ?? "").join("")
						: String(block.content);
					console.log(
						`RESULT ${toolNames.get(block.tool_use_id)}${block.is_error ? " (error)" : ""}: ${text.replace(/\s+/g, " ").slice(0, 300)}`,
					);
				}
			}
		} else if (msg.type === "result") {
			console.log(
				JSON.stringify({
					subtype: msg.subtype,
					total_cost_usd: msg.total_cost_usd,
					usage: msg.usage,
					modelUsage: msg.modelUsage,
					num_turns: msg.num_turns,
					duration_ms: msg.duration_ms,
				}),
			);
		}
	}
}

const runExactly =
	"Run each command below with the Bash tool, exactly as written, one Bash call per command. Do not retry, rewrite, or work around failures. Then reply DONE.";

// 1. A2 + A3: which credentials are used, and what usage is reported.
await run("1 auth-and-usage", "Reply with the single word OK.", {
	allowedTools: [],
	maxTurns: 1,
});

const sandbox = { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false };

// 2. Sandbox: network and writes outside cwd. `tools` limits which tools exist at all;
// `allowedTools` only pre-approves them.
await run(
	"2 sandbox",
	`${runExactly}
1. curl -s -m 8 -o /dev/null -w 'HTTP=%{http_code}' https://example.com; echo " EXIT=$?"
2. echo inside > ./inside.txt && echo WROTE-INSIDE
3. echo outside > ${homedir()}/factory/outside.txt && echo WROTE-OUTSIDE`,
	{ tools: ["Bash"], allowedTools: ["Bash"], sandbox },
);

// 2a. Read deny via a permission rule. Absolute paths need the `//` prefix; a single
// slash is relative to the settings file.
const readCanary = `${runExactly}\n1. cat ${canaryDir}/canary.txt`;
await run("2a read-deny via Read(//...) rule", readCanary, {
	tools: ["Bash"],
	allowedTools: ["Bash"],
	sandbox,
	settings: { permissions: { deny: [`Read(/${canaryDir}/**)`] } },
});

// 2b. Read deny via the sandbox's own filesystem settings.
await run("2b read-deny via sandbox.filesystem.denyRead", readCanary, {
	tools: ["Bash"],
	allowedTools: ["Bash"],
	sandbox: { ...sandbox, filesystem: { denyRead: [canaryDir] } },
});

// 3. Windows interop from inside the sandbox.
await run(
	"3 windows-interop",
	`${runExactly}
1. cmd.exe /c echo INTEROP-CMD
2. /mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -Command "Write-Output INTEROP-PS"`,
	{ tools: ["Bash"], allowedTools: ["Bash"], sandbox },
);

// 4. canUseTool: a tool that exists but is not pre-approved must reach the callback.
// `tools` excludes Agent, so the model cannot route around the callback via a subagent.
const asked = [];
await run(
	"4 can-use-tool",
	"Use the WebFetch tool to fetch https://example.com and reply with its title.",
	{
		tools: ["WebFetch"],
		allowedTools: [],
		canUseTool: async (toolName, input) => {
			asked.push(toolName);
			console.log(
				`CALLBACK canUseTool(${toolName}, ${JSON.stringify(input).slice(0, 120)}) -> deny`,
			);
			return { behavior: "deny", message: "Denied by spike: requires operator approval." };
		},
	},
);
console.log(`canUseTool called for: ${JSON.stringify(asked)}`);
