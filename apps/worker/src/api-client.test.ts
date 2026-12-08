import { describe, expect, it } from "vitest";
import { ApiError, createWorkerApi, LeaseLostError } from "./api-client.ts";

function client(respond: (req: { url: string; init: RequestInit }) => Response) {
	const calls: { url: string; init: RequestInit }[] = [];
	const api = createWorkerApi({
		baseUrl: "http://localhost:4000",
		token: "fwt_secret",
		fetch: (async (url: URL, init: RequestInit) => {
			calls.push({ url: String(url), init });
			return respond({ url: String(url), init });
		}) as typeof fetch,
	});
	return { api, calls };
}
const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("worker API client", () => {
	it("sends the bearer token and parses the lease response", async () => {
		const { api, calls } = client(() => json({ job: null }));
		expect(await api.lease(5)).toEqual({ job: null });
		expect(calls[0]?.url).toBe("http://localhost:4000/worker/lease");
		expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe("Bearer fwt_secret");
		expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ waitSeconds: 5 });
	});

	it("maps 409 to LeaseLostError", async () => {
		const { api } = client(() => json({ error: "lease_lost" }, 409));
		await expect(api.heartbeat("s")).rejects.toBeInstanceOf(LeaseLostError);
	});

	it("reports other failures with their status", async () => {
		const { api } = client(() => json({}, 500));
		await expect(api.heartbeat("s")).rejects.toMatchObject({ name: "ApiError", status: 500 });
		expect(new ApiError({ status: 1, message: "x" })).toBeInstanceOf(Error);
	});

	it("rejects a response that does not match the contract", async () => {
		const { api } = client(() => json({ nope: true }));
		await expect(api.heartbeat("s")).rejects.toThrow();
	});

	it("posts events without expecting a body", async () => {
		const { api, calls } = client(() => new Response(null, { status: 204 }));
		await api.postEvents("s", [{ kind: "note", data: {} }]);
		expect(calls[0]?.url).toBe("http://localhost:4000/worker/jobs/s/events");
	});
});
