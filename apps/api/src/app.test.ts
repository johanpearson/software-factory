import { HealthResponse } from "@factory/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";

describe("GET /health", () => {
	const app = buildApp();
	afterAll(() => app.close());

	it("returns a response matching the health contract", async () => {
		const res = await app.inject({ method: "GET", url: "/health" });
		expect(res.statusCode).toBe(200);
		expect(HealthResponse.parse(res.json())).toEqual({ status: "ok", service: "api" });
	});
});

describe("loadConfig", () => {
	it("refuses to bind to a non-local address", () => {
		expect(() => loadConfig({ API_HOST: "0.0.0.0" })).toThrow();
	});

	it("defaults to localhost on port 4000", () => {
		expect(loadConfig({})).toMatchObject({
			API_PORT: 4000,
			API_HOST: "127.0.0.1",
			LOG_LEVEL: "info",
		});
	});
});
