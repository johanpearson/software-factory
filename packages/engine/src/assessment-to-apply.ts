// What an operator's decision on an opportunity assessment copies to its idea.
import {
	type ArtefactRef,
	type OpportunityAssessmentFrontMatter,
	parseAssessmentFrontMatter,
} from "@factory/contracts";
import type { ArtefactReader } from "./artefact-hosts.ts";
import { ArtefactVerificationError } from "./artefact-verification-error.ts";
import { contentHashOf } from "./content-hash.ts";

/** The artefact type the Stage 1 workflow reports; its front matter feeds the idea. */
export const ASSESSMENT_ARTEFACT_TYPE = "opportunity_assessment";

/**
 * What the operator's decision on an assessment copies to the idea, or null when the decision is
 * not about an assessment. Reads the document at the commit the approval is bound to and checks
 * it against the recorded hash, so the numbers are the ones in the text the operator was shown.
 *
 * Approving needs a valid, readable document: accepting an idea on numbers nobody can verify is
 * worse than refusing. Rejecting does not. Saying no grants nothing, so a document that cannot be
 * read, does not match its record or has bad front matter must not stop it; the idea is rejected
 * without numbers.
 */
export async function assessmentToApply(
	reader: ArtefactReader | undefined,
	bound: readonly { ref: ArtefactRef }[],
	decision: "approved" | "rejected" | "changes_requested",
): Promise<{ front: OpportunityAssessmentFrontMatter | null } | null> {
	if (decision === "changes_requested") return null;
	const target = bound.find((b) => b.ref.type === ASSESSMENT_ARTEFACT_TYPE)?.ref;
	if (!target) return null;
	if (decision === "approved") return { front: await readFrontMatter(reader, target) };
	try {
		return { front: await readFrontMatter(reader, target) };
	} catch {
		return { front: null };
	}
}

const nameOf = (target: ArtefactRef) => `${target.repo}:${target.path}@${target.commitSha}`;

/** The document's bytes at the recorded commit. */
async function readBytes(source: {
	reader: ArtefactReader | undefined;
	target: ArtefactRef;
}): Promise<Uint8Array> {
	const { reader, target } = source;
	const name = nameOf(target);
	if (!reader) {
		throw new ArtefactVerificationError(`cannot read ${name}: no artefact reader is configured`);
	}
	const bytes = await reader.read(target);
	if (!bytes) throw new ArtefactVerificationError(`${name} cannot be read`);
	return bytes;
}

/** A commit cannot change, so a different hash means the record or the source is wrong. */
function assertIntact(bytes: Uint8Array, target: ArtefactRef): void {
	if (contentHashOf(bytes) === target.contentHash) return;
	throw new ArtefactVerificationError(`${nameOf(target)} does not match its recorded hash`);
}

/** Throws `ArtefactVerificationError` unless the document is readable, intact and well formed. */
async function readFrontMatter(
	reader: ArtefactReader | undefined,
	target: ArtefactRef,
): Promise<OpportunityAssessmentFrontMatter> {
	const bytes = await readBytes({ reader, target });
	assertIntact(bytes, target);
	const parsed = parseAssessmentFrontMatter(new TextDecoder().decode(bytes));
	if (parsed.ok) return parsed.value;
	throw new ArtefactVerificationError(
		`${nameOf(target)} has no valid verdict and score: ${parsed.error}`,
	);
}
