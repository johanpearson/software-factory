import { describe, expect, it } from "vitest";
import { KeyedLock } from "./keyed-lock.ts";

/** A promise the test settles by hand. */
function gate() {
	let open = () => {};
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { opened, open };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("KeyedLock", () => {
	it("runs work with the same key one at a time, in order", async () => {
		const lock = new KeyedLock();
		const order: string[] = [];
		const first = gate();
		const a = lock.run("k", async () => {
			order.push("a start");
			await first.opened;
			order.push("a end");
		});
		const b = lock.run("k", async () => void order.push("b"));
		await tick();
		expect(order).toEqual(["a start"]);
		first.open();
		await Promise.all([a, b]);
		expect(order).toEqual(["a start", "a end", "b"]);
	});

	it("runs work with different keys side by side", async () => {
		const lock = new KeyedLock();
		const held = gate();
		const started: string[] = [];
		const a = lock.run("a", async () => {
			started.push("a");
			await held.opened;
		});
		const b = lock.run("b", async () => void started.push("b"));
		await b;
		expect(started).toEqual(["a", "b"]);
		held.open();
		await a;
	});

	it("passes a failure to its caller and still runs the next in line", async () => {
		const lock = new KeyedLock();
		const failing = lock.run("k", async () => {
			throw new Error("boom");
		});
		const next = lock.run("k", async () => "ran");
		await expect(failing).rejects.toThrow("boom");
		expect(await next).toBe("ran");
	});
});
