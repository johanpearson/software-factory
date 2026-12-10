// Worker settings over HTTP (#55): the operator reads and replaces them; input is validated.
import { WorkerSettings } from "@factory/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { useWorkerFixture } from "./worker-fixture.ts";

const fx = useWorkerFixture();

afterEach(async () => {
	// Later files expect the lifted limit (global-setup.ts).
	await fx.owner.query(
		"update worker_settings set concurrency = 1000, quiet_start = null, quiet_end = null, quiet_time_zone = null",
	);
});

const put = (payload: object, headers = fx.operatorHeaders) =>
	fx.h.app.inject({ method: "POST", url: "/settings/worker", headers, payload });

describe("worker settings routes", () => {
	it("replaces the settings and reads them back", async () => {
		const wanted = {
			concurrency: 2,
			quietHours: { start: "22:00", end: "07:00", timeZone: "Europe/Stockholm" },
		};
		const saved = await put(wanted);
		expect(saved.statusCode, saved.body).toBe(200);
		expect(saved.json()).toEqual(wanted);

		const read = await fx.h.app.inject({
			method: "GET",
			url: "/settings/worker",
			headers: fx.operatorHeaders,
		});
		expect(WorkerSettings.parse(read.json())).toEqual(wanted);
	});

	it("refuses concurrency above 2 and a malformed window", async () => {
		expect((await put({ concurrency: 3, quietHours: null })).statusCode).toBe(400);
		const badTime = { start: "25:00", end: "07:00", timeZone: "UTC" };
		expect((await put({ concurrency: 1, quietHours: badTime })).statusCode).toBe(400);
	});

	it("refuses a worker token", async () => {
		const { headers } = await fx.enrol("settings");
		const read = await fx.h.app.inject({ method: "GET", url: "/settings/worker", headers });
		expect(read.statusCode).toBe(403);
		expect((await put({ concurrency: 2, quietHours: null }, headers)).statusCode).toBe(403);
	});
});
