import {
	ArtefactVerificationError,
	DefinitionStateError,
	ForbiddenError,
	IdeaStateError,
	InvalidEnrolmentError,
	InvalidEventError,
	LeaseLostError,
	NotFoundError,
	RunStateError,
} from "@factory/engine";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildApp } from "./app.ts";
import { CsrfError, UnauthenticatedError } from "./auth/index.ts";
import { responseFor } from "./error-responses.ts";

const zodError = () => {
	const parsed = z.object({ id: z.uuid() }).safeParse({ id: "nope" });
	if (parsed.success) throw new Error("expected a parse failure");
	return parsed.error;
};

describe("responseFor", () => {
	it.each([
		["a malformed request", zodError(), 400, "invalid_request"],
		["no credential", new UnauthenticatedError(), 401, "unauthenticated"],
		["a missing CSRF token", new CsrfError(), 403, "csrf"],
		["a bad enrolment code", new InvalidEnrolmentError("used"), 403, "invalid_enrolment_code"],
		["a lost lease", new LeaseLostError("gone"), 409, "lease_lost"],
		["a forbidden action", new ForbiddenError("no"), 403, "forbidden"],
		["an unknown id", new NotFoundError("missing"), 404, "not_found"],
		["a failed artefact check", new ArtefactVerificationError("hash"), 409, "conflict"],
		["an event the step cannot take", new InvalidEventError("bad"), 409, "conflict"],
		["an idea in the wrong state", new IdeaStateError("state"), 409, "conflict"],
		["a run in the wrong state", new RunStateError("state"), 409, "conflict"],
		["a retired or kept definition", new DefinitionStateError("retired"), 409, "conflict"],
	])("answers %s", (_what, error, status, code) => {
		expect(responseFor(error)).toMatchObject({ status, body: { error: code } });
	});

	it("carries the message of the errors that explain themselves", () => {
		expect(responseFor(new NotFoundError("idea 7"))?.body).toEqual({
			error: "not_found",
			message: "idea 7",
		});
	});

	it("tells a guesser nothing about why an enrolment code failed", () => {
		expect(responseFor(new InvalidEnrolmentError("expired"))?.body).toEqual({
			error: "invalid_enrolment_code",
		});
	});

	it("has no answer for an error nobody planned for", () => {
		expect(responseFor(new Error("boom"))).toBeNull();
		expect(responseFor("a string")).toBeNull();
	});
});

describe("the app's error handler", () => {
	it("answers 500 without leaking the cause of an unplanned error", async () => {
		const app = buildApp();
		app.get("/boom", async () => {
			throw new Error("database password is hunter2");
		});
		const res = await app.inject({ method: "GET", url: "/boom" });
		expect(res.statusCode).toBe(500);
		expect(res.json()).toEqual({ error: "internal" });
		expect(res.body).not.toContain("hunter2");
		await app.close();
	});
});
