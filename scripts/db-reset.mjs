#!/usr/bin/env node
// Resets the local dev database: drops the Postgres volume, starts it again, migrates.
//
// Why drop the volume: append-only triggers block deleting rows, so the only clean
// slate is a new volume. Everything in the dev database is lost, including the
// worker enrolment; enrol the worker again afterwards (docs/operations/local-dashboard.md).
//
//   pnpm db:reset          asks before it deletes anything
//   pnpm db:reset --yes    does not ask
import { createInterface } from "node:readline/promises";
import { envValue, sh } from "./lib.mjs";

const die = (message) => {
	console.error(`db-reset: ${message}`);
	process.exit(1);
};

// Read DATABASE_URL from the environment first, then .env, as db:migrate does.
const url = process.env.DATABASE_URL || envValue("DATABASE_URL");
if (!url) die("DATABASE_URL is not set (environment or .env)");

let host;
try {
	host = new URL(url).hostname;
} catch {
	die("DATABASE_URL is not a valid URL");
}
if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) {
	die(`refusing to reset: database host is '${host}', not localhost`);
}

console.log(`This deletes ALL data in the local factory database (${host}) and its Docker volume.`);
if (!process.argv.includes("--yes")) {
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	const answer = await rl.question("Type 'reset' to continue: ");
	rl.close();
	if (answer.trim() !== "reset") die("cancelled");
}

for (const command of [
	"docker compose down --volumes",
	"docker compose up -d --wait postgres",
	"pnpm db:migrate",
]) {
	if (sh(command).status !== 0) die(`"${command}" failed`);
}
console.log(
	"Done. Enrol the worker again: pnpm --filter @factory/api worker:code, then pnpm --filter @factory/worker enrol (in WSL).",
);
