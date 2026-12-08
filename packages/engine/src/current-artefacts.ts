import type { DecideApprovalRequest } from "@factory/contracts";
import type { CurrentArtefact } from "./approval-types.ts";
import { boundArtefacts } from "./artefact-queries.ts";
import { ArtefactVerificationError } from "./artefact-verification-error.ts";
import type { EngineContext } from "./context.ts";
import { read } from "./unit-of-work.ts";

/**
 * What each bound artefact is now. Approving grants something, so for an approval this asks the
 * resolver and fails closed when it cannot. Any other decision grants nothing: it keeps what was
 * bound, so rejecting does not depend on GitHub, or on the document still being where the check
 * looks (#107).
 */
export async function currentArtefacts(
	ctx: EngineContext,
	approvalId: string,
	decision: DecideApprovalRequest["decision"],
): Promise<CurrentArtefact[]> {
	const refs = await read(ctx, (db) => boundArtefacts(db, approvalId));
	if (refs.length === 0) return [];
	if (decision !== "approved") {
		return refs.map((ref) => ({ ref, nowHash: ref.contentHash, nowCommitSha: ref.commitSha }));
	}
	const resolver = ctx.artefactResolver;
	if (!resolver) {
		throw new ArtefactVerificationError(
			"approval is bound to artefacts but no artefact resolver is configured",
		);
	}
	return Promise.all(
		refs.map(async (ref) => {
			const now = await resolver.current({ repo: ref.repo, path: ref.path, ref: ref.ref });
			if (!now) throw new ArtefactVerificationError(`${ref.repo}:${ref.path} no longer exists`);
			return { ref, nowHash: now.contentHash, nowCommitSha: now.commitSha };
		}),
	);
}
