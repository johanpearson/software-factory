import { CSRF_HEADER, type SessionView } from "@factory/contracts";
import type { z } from "zod";

/** A non-2xx answer. `code` is the API's `error` field when it sent one. */
export class ApiError extends Error {
	override name = "ApiError";
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

// Held in memory only: the session cookie is HTTP-only, and the CSRF token must not outlive the page.
let csrfToken: string | null = null;

async function request<S extends z.ZodType>(
	method: "GET" | "POST",
	path: string,
	schema: S,
	body?: unknown,
): Promise<z.infer<S>> {
	const headers: Record<string, string> = {};
	if (body !== undefined) headers["content-type"] = "application/json";
	if (method !== "GET" && csrfToken) headers[CSRF_HEADER] = csrfToken;
	const res = await fetch(`/api${path}`, {
		method,
		headers,
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (!res.ok) {
		const detail: unknown = await res.json().catch(() => ({}));
		const { error, message } = (typeof detail === "object" && detail ? detail : {}) as {
			error?: string;
			message?: string;
		};
		throw new ApiError(res.status, error ?? "error", message ?? `${method} ${path}: ${res.status}`);
	}
	// 204 has no body; schemas for such calls accept undefined.
	const json: unknown = res.status === 204 ? undefined : await res.json();
	return schema.parse(json);
}

export const apiGet = <S extends z.ZodType>(path: string, schema: S) =>
	request("GET", path, schema);
export const apiPost = <S extends z.ZodType>(path: string, schema: S, body?: unknown) =>
	request("POST", path, schema, body);

export function rememberSession(session: SessionView): SessionView {
	csrfToken = session.csrfToken;
	return session;
}
export function forgetSession(): void {
	csrfToken = null;
}
