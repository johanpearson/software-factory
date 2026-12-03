import type { WorkerEvent } from "@factory/contracts";
import { describe, expect, it } from "vitest";
import { EventSink } from "./event-sink.ts";

const note = (n: number): WorkerEvent => ({ kind: "note", data: { n } });

describe("EventSink", () => {
	it("sends batches in order and flushes the rest", async () => {
		const sent: number[][] = [];
		const sink = new EventSink(async (events) => {
			sent.push(events.map((e) => (e.data as { n: number }).n));
		}, 2);
		for (let i = 0; i < 5; i++) sink.push(note(i));
		await sink.flush();
		expect(sent).toEqual([[0, 1], [2, 3], [4]]);
	});

	it("rethrows the first send error at flush and stops sending", async () => {
		let calls = 0;
		const sink = new EventSink(async () => {
			calls++;
			throw new Error("lease lost");
		}, 1);
		sink.push(note(1));
		sink.push(note(2));
		await expect(sink.flush()).rejects.toThrow("lease lost");
		expect(calls).toBe(1);
	});
});
