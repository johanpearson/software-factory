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
import { ZodError } from "zod";
import { CsrfError, UnauthenticatedError } from "./auth/index.ts";

export interface ErrorResponse {
	status: number;
	body: Record<string, unknown>;
}

type ErrorClass = abstract new (...args: never[]) => Error;

interface ErrorRule {
	match: ErrorClass;
	status: number;
	respond: (error: never) => Record<string, unknown>;
}

const withMessage = (code: string) => (error: Error) => ({ error: code, message: error.message });
const conflict = withMessage("conflict");

/** The first rule that matches wins. Anything not listed is a bug and answers 500 elsewhere. */
const rules: readonly ErrorRule[] = [
	{
		match: ZodError,
		status: 400,
		respond: (error: ZodError) => ({ error: "invalid_request", issues: error.issues }),
	},
	{ match: UnauthenticatedError, status: 401, respond: () => ({ error: "unauthenticated" }) },
	{ match: CsrfError, status: 403, respond: () => ({ error: "csrf" }) },
	// One answer for unknown, used and expired, so a guesser learns nothing.
	{
		match: InvalidEnrolmentError,
		status: 403,
		respond: () => ({ error: "invalid_enrolment_code" }),
	},
	{ match: LeaseLostError, status: 409, respond: withMessage("lease_lost") },
	{ match: ForbiddenError, status: 403, respond: withMessage("forbidden") },
	{ match: NotFoundError, status: 404, respond: withMessage("not_found") },
	{ match: ArtefactVerificationError, status: 409, respond: conflict },
	{ match: InvalidEventError, status: 409, respond: conflict },
	{ match: IdeaStateError, status: 409, respond: conflict },
	{ match: DefinitionStateError, status: 409, respond: conflict },
	{ match: RunStateError, status: 409, respond: conflict },
];

/** The client's answer for a known error, or null for one that is a bug. */
export function responseFor(error: unknown): ErrorResponse | null {
	const rule = rules.find((r) => error instanceof r.match);
	return rule ? { status: rule.status, body: rule.respond(error as never) } : null;
}
