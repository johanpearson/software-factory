import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import {
	createLogger,
	createSecretResolver,
	envSource,
	fileSource,
	MASK,
	MissingSecretError,
	Redactor,
	reveal,
} from "../src/index.ts";

function collector() {
	const chunks: string[] = [];
	const stream = new Writable({
		write(chunk, _enc, done) {
			chunks.push(chunk.toString());
			done();
		},
	});
	return { stream, output: () => chunks.join("") };
}

const TOKEN = "s3cr3t-value-0123456789";

describe("a secret passed to a log call never appears in the output", () => {
	it("masks a resolved secret in the message, fields, nested objects and errors", async () => {
		const redactor = new Redactor();
		const resolver = createSecretResolver({
			sources: [envSource({ FACTORY_WORKER_TOKEN: TOKEN })],
			redactor,
		});
		const token = await resolver.require("FACTORY_WORKER_TOKEN");
		const sink = collector();
		const log = createLogger({ name: "test", redactor, destination: sink.stream });

		// The value reaches the logger only if code unwraps it, which is the case the redactor covers.
		const raw = reveal(token);
		log.info(`token is ${raw}`);
		log.info({ token: raw, nested: { deep: [raw] } }, "fields");
		log.error({ err: new Error(`request failed with ${raw}`) }, "boom");

		expect(sink.output()).not.toContain(TOKEN);
		expect(sink.output()).toContain(MASK);
	});

	it("masks the JSON-escaped and URL-encoded forms", () => {
		const redactor = new Redactor();
		const value = 'pa"ss/word+12345';
		redactor.add(value);
		const sink = collector();
		const log = createLogger({ name: "test", redactor, destination: sink.stream });

		log.info({ value }, `https://x/?p=${encodeURIComponent(value)}`);

		expect(sink.output()).not.toContain(value);
		expect(sink.output()).not.toContain('pa\\"ss');
		expect(sink.output()).not.toContain(encodeURIComponent(value));
	});

	it("masks known token shapes that were never configured", () => {
		const redactor = new Redactor();
		const samples = [
			`ghp_${"a".repeat(36)}`,
			`github_pat_${"B1".repeat(20)}`,
			`sk-ant-oat01-${"x".repeat(30)}`,
			`Bearer ${"abc123".repeat(5)}`,
			"eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.c2lnbmF0dXJl",
			"postgres://factory_app:hunter2hunter2@127.0.0.1:5442/factory",
		];
		for (const sample of samples) {
			const out = redactor.redact(`value ${sample} end`);
			expect(out, sample).toContain(MASK);
		}
		expect(redactor.redact(samples[5] as string)).toContain("@127.0.0.1:5442/factory");
		expect(redactor.redact(samples[5] as string)).not.toContain("hunter2");
	});

	it("leaves ordinary log lines alone", () => {
		expect(new Redactor().redact("leased job step-1 attempt 2")).toBe(
			"leased job step-1 attempt 2",
		);
	});

	it("masks the longer secret whole when one contains another", () => {
		const redactor = new Redactor();
		redactor.add("abcdefgh");
		redactor.add("abcdefgh-and-more");
		expect(redactor.redact("x abcdefgh-and-more y")).toBe(`x ${MASK} y`);
	});

	it("refuses a secret too short to mask safely", () => {
		expect(() => new Redactor().add("short")).toThrow(/at least/);
	});
});

describe("resolver", () => {
	it("uses the first source that has the name", async () => {
		const resolver = createSecretResolver({
			sources: [envSource({}), envSource({ GITHUB_TOKEN: "from-second-source" })],
			redactor: new Redactor(),
		});
		expect(reveal(await resolver.require("GITHUB_TOKEN"))).toBe("from-second-source");
	});

	it("treats an empty value as unset", async () => {
		const resolver = createSecretResolver({
			sources: [envSource({ GITHUB_TOKEN: "" })],
			redactor: new Redactor(),
		});
		expect(await resolver.find("GITHUB_TOKEN")).toBeUndefined();
	});

	it("names the missing secret, never a value", async () => {
		const resolver = createSecretResolver({ sources: [], redactor: new Redactor() });
		await expect(resolver.require("GITHUB_TOKEN")).rejects.toThrow(MissingSecretError);
		await expect(resolver.require("GITHUB_TOKEN")).rejects.toThrow("GITHUB_TOKEN");
	});

	it("reads a dotenv file, and treats a missing file as empty", async () => {
		const dir = await mkdtemp(join(tmpdir(), "secrets-"));
		const path = join(dir, "secrets.env");
		await writeFile(path, "GITHUB_TOKEN=ghp_file_value_0123456789\n");
		const redactor = new Redactor();
		const resolver = createSecretResolver({
			sources: [fileSource(join(dir, "absent.env")), fileSource(path)],
			redactor,
		});
		expect(reveal(await resolver.require("GITHUB_TOKEN"))).toBe("ghp_file_value_0123456789");
		expect(redactor.redact("ghp_file_value_0123456789")).toBe(MASK);
	});
});

describe("Secret", () => {
	const make = async () =>
		createSecretResolver({
			sources: [envSource({ FACTORY_WORKER_TOKEN: TOKEN })],
			redactor: new Redactor(),
		}).require("FACTORY_WORKER_TOKEN");

	it("never shows the value when logged, serialised or interpolated", async () => {
		const secret = await make();
		const sink = collector();
		const log = createLogger({ name: "test", redactor: new Redactor(), destination: sink.stream });
		log.info({ secret }, `interpolated ${secret}`);

		const shown = [
			String(secret),
			`${secret}`,
			JSON.stringify({ secret }),
			inspect(secret, { showHidden: true, depth: 5 }),
			inspect({ nested: [secret] }),
			JSON.stringify({ ...secret }),
			Object.keys(secret).join(),
			sink.output(),
		].join(" | ");
		expect(shown).not.toContain(TOKEN);
		expect(shown).toContain("[redacted]");
	});

	it("is read only through reveal", async () => {
		expect(reveal(await make())).toBe(TOKEN);
	});

	it("is not assignable to string", async () => {
		const secret = await make();
		// @ts-expect-error a Secret must not flow where a string is expected
		const asString: string = secret;
		expect(typeof asString).toBe("object");
	});
});
