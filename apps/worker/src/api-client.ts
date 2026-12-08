import {
	CompleteJobResponse,
	type EnrolWorkerRequest,
	EnrolWorkerResponse,
	HeartbeatResponse,
	type JobResult,
	LeaseResponse,
	type ToolApprovalRequest,
	ToolApprovalStatus,
	type WorkerEvent,
} from "@factory/contracts";
import type { z } from "zod";

/** The API says this worker no longer holds the lease (409). The job is someone else's now. */
export class LeaseLostError extends Error {
	override name = "LeaseLostError";
}

export class ApiError extends Error {
	override name = "ApiError";
	readonly status: number;
	constructor(failure: { status: number; message: string }) {
		super(failure.message);
		this.status = failure.status;
	}
}

export interface WorkerApi {
	lease(waitSeconds: number, signal?: AbortSignal): Promise<LeaseResponse>;
	heartbeat(stepRunId: string): Promise<HeartbeatResponse>;
	postEvents(stepRunId: string, events: WorkerEvent[]): Promise<void>;
	complete(stepRunId: string, result: JobResult): Promise<CompleteJobResponse>;
	requestApproval(stepRunId: string, request: ToolApprovalRequest): Promise<ToolApprovalStatus>;
	getApproval(stepRunId: string, approvalId: string): Promise<ToolApprovalStatus>;
}

interface ClientOptions {
	baseUrl: string;
	token: string;
	fetch?: typeof fetch;
}

interface ApiCall<T> {
	method: "GET" | "POST";
	path: string;
	/** Null for a response with no body. */
	schema: z.ZodType<T> | null;
	body?: unknown;
	signal?: AbortSignal;
}

/** Every response is parsed with the shared contract: the API is an external boundary. */
export function createWorkerApi(options: ClientOptions): WorkerApi {
	const doFetch = options.fetch ?? fetch;

	async function call<T>(request: ApiCall<T>): Promise<T> {
		const { method, path, schema, body, signal } = request;
		const res = await doFetch(new URL(path, options.baseUrl), {
			method,
			headers: {
				authorization: `Bearer ${options.token}`,
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
			signal,
		});
		if (res.status === 409) throw new LeaseLostError(`409 on ${method} ${path}`);
		if (!res.ok)
			throw new ApiError({ status: res.status, message: `${res.status} on ${method} ${path}` });
		if (!schema) return undefined as T;
		return schema.parse(await res.json());
	}

	const job = (id: string) => `/worker/jobs/${id}`;
	const post = <T>(path: string, schema: z.ZodType<T> | null, body?: unknown) =>
		call({ method: "POST", path, schema, body });
	return {
		lease: (waitSeconds, signal) =>
			call({
				method: "POST",
				path: "/worker/lease",
				schema: LeaseResponse,
				body: { waitSeconds },
				signal,
			}),
		heartbeat: (id) => post(`${job(id)}/heartbeat`, HeartbeatResponse),
		postEvents: (id, events) => post(`${job(id)}/events`, null, { events }),
		complete: (id, result) => post(`${job(id)}/complete`, CompleteJobResponse, result),
		requestApproval: (id, request) => post(`${job(id)}/approvals`, ToolApprovalStatus, request),
		getApproval: (id, approvalId) =>
			call({
				method: "GET",
				path: `${job(id)}/approvals/${approvalId}`,
				schema: ToolApprovalStatus,
			}),
	};
}

export async function enrol(
	baseUrl: string,
	request: EnrolWorkerRequest,
): Promise<EnrolWorkerResponse> {
	const res = await fetch(new URL("/worker/enrol", baseUrl), {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(request),
	});
	if (!res.ok)
		throw new ApiError({ status: res.status, message: `enrolment failed with ${res.status}` });
	return EnrolWorkerResponse.parse(await res.json());
}
