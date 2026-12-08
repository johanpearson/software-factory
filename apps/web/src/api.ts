import { CSRF_HEADER, SessionView } from "@factory/contracts";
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

/**
 * Asks the API for the session again. The module variable above does not survive a hot reload,
 * and another tab signing in replaces the session, while the cookie stays valid; the token is
 * recoverable as long as the session is.
 */
async function refreshCsrfToken(): Promise<boolean> {
	const res = await fetch("/api/auth/session");
	if (!res.ok) return false;
	const parsed = SessionView.safeParse(await res.json().catch(() => null));
	if (!parsed.success) return false;
	csrfToken = parsed.data.csrfToken;
	return true;
}

async function send(method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
	const headers: Record<string, string> = {};
	if (body !== undefined) headers["content-type"] = "application/json";
	if (method !== "GET" && csrfToken) headers[CSRF_HEADER] = csrfToken;
	return fetch(`/api${path}`, {
		method,
		headers,
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}

/** What a request asks for. */
interface ApiCall {
	method: "GET" | "POST";
	path: string;
	body?: unknown;
}

/** A response, with the error body read once if the call failed. */
interface Answer {
	res: Response;
	detail: unknown;
}

async function answer(method: "GET" | "POST", path: string, body?: unknown): Promise<Answer> {
	const res = await send(method, path, body);
	return { res, detail: res.ok ? undefined : await res.json().catch(() => ({})) };
}

type ErrorBody = { error?: string; message?: string };
const errorBody = (detail: unknown): ErrorBody =>
	typeof detail === "object" && detail ? (detail as ErrorBody) : {};

/**
 * A 403 "csrf" means the token is missing or stale, not that the caller may not do this. Read the
 * session once and try again; if that does not help, the session is gone.
 */
async function answerWithCsrfRetry(call: ApiCall): Promise<Answer> {
	const { method, path, body } = call;
	const first = await answer(method, path, body);
	const isStaleToken =
		!first.res.ok && first.res.status === 403 && errorBody(first.detail).error === "csrf";
	if (!isStaleToken) return first;
	if (!(await refreshCsrfToken())) {
		throw new ApiError(403, "csrf", "Your session has expired. Reload the page and sign in again.");
	}
	return answer(method, path, body);
}

function apiErrorFor({ res, detail }: Answer, call: string): ApiError {
	const { error, message } = errorBody(detail);
	return new ApiError(
		res.status,
		error ?? "error",
		error === "csrf"
			? "The page lost its session token. Reload the page."
			: (message ?? `${call}: ${res.status}`),
	);
}

async function request<S extends z.ZodType>(
	method: "GET" | "POST",
	path: string,
	schema: S,
	body?: unknown,
): Promise<z.infer<S>> {
	const done = await answerWithCsrfRetry({ method, path, body });
	if (!done.res.ok) throw apiErrorFor(done, `${method} ${path}`);
	// 204 has no body; schemas for such calls accept undefined.
	const json: unknown = done.res.status === 204 ? undefined : await done.res.json();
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
