#!/usr/bin/env node
// Read-only checks for the local setup. Changes nothing. Exits 1 if a required check fails.
// Run it with `pnpm run doctor` (plain `pnpm doctor` is a pnpm built-in that prints nothing).
import { fileInAnyHome } from "./home-files.mjs";
import { envLines, envValue, sh } from "./lib.mjs";

let failed = false;
const ok = (message) => console.log(`  ok    ${message}`);
const bad = (message) => {
	console.log(`  FAIL  ${message}`);
	failed = true;
};
const todo = (message) => console.log(`  todo  ${message}`);

const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor >= 24) ok(`Node v${process.versions.node}`);
else bad("Node 24 or newer is required");

const pnpm = sh("pnpm -v", { quiet: true });
if (pnpm.status === 0) ok(`pnpm ${pnpm.stdout.trim()}`);
else bad("pnpm is missing");

if (sh("docker info", { quiet: true }).status === 0) ok("Docker is running");
else bad("Docker is not running");

if (envLines().length > 0) {
	ok(".env exists");
	if (envValue("OPERATOR_PASSWORD_HASH") && envValue("OPERATOR_TOTP_SECRET")) {
		ok("operator login is configured");
	} else {
		bad("OPERATOR_* missing in .env (pnpm --filter @factory/api auth:setup)");
	}
} else {
	bad(".env is missing (pnpm bootstrap creates it)");
}

// Names only: values may be keys. The worker refuses these (ADR 0001).
const overrides = Object.keys(process.env)
	.filter((name) => /^(ANTHROPIC_|CLAUDE_CODE_USE_)/.test(name))
	.sort();
if (overrides.length === 0) ok("no billing-override variables");
else bad(`set in this shell: ${overrides.join(",")}`);

// The worker runs in WSL, so its enrolment file is in the WSL home. Check this home as well, for
// a worker started elsewhere.
const enrolment = ".factory/worker.env";
if (fileInAnyHome(enrolment)) ok("worker is enrolled");
else todo("worker not enrolled (pnpm --filter @factory/api worker:code, then enrol in WSL)");

if (envValue("GITHUB_TOKEN")) ok("GITHUB_TOKEN set");
else todo("GITHUB_TOKEN not set (needed from #47)");

process.exit(failed ? 1 : 0);
