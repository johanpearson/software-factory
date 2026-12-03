import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { SECRET_NAMES } from "../src/index.ts";

const root = fileURLToPath(new URL("../../..", import.meta.url));

function* sourceFiles(dir: string): Generator<string> {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name === "dist") continue;
		const path = join(dir, entry.name);
		if (entry.isDirectory()) yield* sourceFiles(path);
		else if (/\.ts$/.test(entry.name)) yield path;
	}
}

it("nothing outside @factory/secrets reads a secret from the environment", () => {
	const names = SECRET_NAMES.join("|");
	// `process.env.NAME`, `env.NAME`, `env["NAME"]`, or NAME as a schema key in a config object.
	const direct = new RegExp(`env.(${names})\b|env[["'](${names})["']]|^s*(${names}):s*z.`, "m");
	const offenders: string[] = [];
	for (const group of ["apps", "packages"]) {
		for (const pkg of readdirSync(join(root, group))) {
			if (group === "packages" && pkg === "secrets") continue;
			for (const file of sourceFiles(join(root, group, pkg))) {
				if (direct.test(readFileSync(file, "utf8"))) offenders.push(relative(root, file));
			}
		}
	}
	expect(offenders).toEqual([]);
});
