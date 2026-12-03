// Exchanges a one-time code for a worker token and stores it where the launcher looks.
// `pnpm --filter @factory/worker enrol --code <code> --repo <absolute path> [--name wsl] [--api <url>]`
import { existsSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, posix } from "node:path";
import { parseArgs } from "node:util";
import { ApiError, enrol } from "./api-client.ts";
import { DEFAULT_ENV_FILE, renderWorkerEnv } from "./env-file.ts";
import { assertSubscriptionEnvironment } from "./subscription-guard.ts";

const { values } = parseArgs({
	options: {
		code: { type: "string" },
		repo: { type: "string" },
		name: { type: "string", default: "wsl" },
		api: { type: "string", default: "http://localhost:4000" },
		out: { type: "string", default: DEFAULT_ENV_FILE },
		force: { type: "boolean", default: false },
	},
});

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}

// Same rule as the worker itself: this environment is the one the worker will inherit.
assertSubscriptionEnvironment(process.env);
if (!values.code)
	fail("--code is required. Create one with `pnpm --filter @factory/api worker:code`.");
if (!values.repo || !posix.isAbsolute(values.repo)) {
	fail("--repo must be the absolute path of the product repository checkout, as seen from WSL.");
}

// Check before enrolling: the code works once, so a failed write afterwards would lose the token.
if (!values.force && existsSync(values.out)) {
	fail(
		`${values.out} already exists. Pass --force to replace it (the old token stays valid until revoked).`,
	);
}

// Same for a value the file cannot hold: validate with a stand-in token before using the real code.
renderWorkerEnv({ apiUrl: values.api, token: "fwt_check", repoDir: values.repo });

try {
	await mkdir(dirname(values.out), { recursive: true, mode: 0o700 });
	const { workerId, token } = await enrol(values.api, {
		code: values.code,
		name: values.name,
		capabilities: {
			os: process.platform,
			runtimeProfiles: ["claude-code/subscription"],
			tools: [],
		},
	});
	await writeFile(
		values.out,
		renderWorkerEnv({ apiUrl: values.api, token, repoDir: values.repo }),
		{ mode: 0o600 },
	);
	await chmod(values.out, 0o600);
	console.log(`Enrolled worker ${workerId}. Credentials saved to ${values.out}.`);
} catch (error) {
	if (error instanceof ApiError && error.status === 403) {
		fail("The API refused the code: unknown, already used or expired. Create a new one.");
	}
	throw error;
}
