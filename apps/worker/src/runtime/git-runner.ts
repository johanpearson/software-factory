import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { reveal, type Secret } from "@factory/secrets";

const exec = promisify(execFile);

const FACTORY_NAME = "Software Factory";
const FACTORY_EMAIL = "factory@software-factory.invalid";
const MAX_BLOB_BYTES = 2 * 1024 * 1024;

export type GitRunner = {
	(args: string[]): Promise<string>;
	(args: string[], opts: { binary: true }): Promise<Buffer>;
	(args: string[], opts: { token: Secret }): Promise<string>;
};

const BASE_GIT_CONFIG: readonly [string, string][] = [
	["core.hooksPath", "/dev/null"],
	["commit.gpgsign", "false"],
	["credential.helper", ""],
];

/** The token travels as a config header in the child's environment, never in argv or the URL. */
function gitConfig(token?: Secret): [string, string][] {
	if (!token) return [...BASE_GIT_CONFIG];
	const basic = Buffer.from(`x-access-token:${reveal(token)}`).toString("base64");
	return [...BASE_GIT_CONFIG, ["http.extraHeader", `Authorization: Basic ${basic}`]];
}

const FACTORY_IDENTITY = {
	GIT_AUTHOR_NAME: FACTORY_NAME,
	GIT_AUTHOR_EMAIL: FACTORY_EMAIL,
	GIT_COMMITTER_NAME: FACTORY_NAME,
	GIT_COMMITTER_EMAIL: FACTORY_EMAIL,
};

/** `GIT_CONFIG_*` variables: config for one command that leaves no file behind. */
function configEnv(config: readonly [string, string][]): Record<string, string> {
	const entries = config.flatMap(([key, value], i) => [
		[`GIT_CONFIG_KEY_${i}`, key],
		[`GIT_CONFIG_VALUE_${i}`, value],
	]);
	return { GIT_CONFIG_COUNT: String(config.length), ...Object.fromEntries(entries) };
}

/** A minimal environment: no inherited credentials, hooks off. */
const gitEnv = (token?: Secret): Record<string, string> => ({
	PATH: process.env.PATH ?? "",
	HOME: process.env.HOME ?? "",
	GIT_TERMINAL_PROMPT: "0",
	...FACTORY_IDENTITY,
	...configEnv(gitConfig(token)),
});

/**
 * The first line names the failing git command; stderr says why. Neither holds the token, but
 * scrub anyway.
 */
function gitFailure(args: string[], err: unknown, redact: (text: string) => string): Error {
	const stderr = String((err as { stderr?: unknown }).stderr ?? "").trim();
	return new Error(redact(`git ${args[0]} failed: ${stderr}`.slice(0, 1000)));
}

interface GitCall {
	cwd: string;
	args: string[];
	opts?: { binary?: true; token?: Secret };
}

async function execGit({ cwd, args, opts }: GitCall): Promise<string | Buffer> {
	const { stdout } = await exec("git", ["--literal-pathspecs", ...args], {
		cwd,
		env: gitEnv(opts?.token),
		encoding: opts?.binary ? "buffer" : "utf8",
		maxBuffer: MAX_BLOB_BYTES,
	});
	return stdout;
}

export function gitRunner(cwd: string, redact: (text: string) => string): GitRunner {
	const run = (args: string[], opts?: GitCall["opts"]) =>
		execGit({ cwd, args, opts }).catch((err) => {
			throw gitFailure(args, err, redact);
		});
	return run as GitRunner;
}
