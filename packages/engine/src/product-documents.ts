// The documents a product has: what the operator approved in its product.define run (#197).
import type { ProductDocument, ProductView } from "@factory/contracts";
import { approval, approvalArtefact, artefact, type schema } from "@factory/db";
import { and, asc, desc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

type Db = NodePgDatabase<typeof schema>;

/**
 * Artefacts bound to an approved approval of the product's definition run. A path approved more
 * than once (after a revision) is listed once, at the commit approved last. Pending, rejected and
 * changes-requested approvals bind drafts, not documents, so they are left out.
 */
export async function loadProductDocuments(
	db: Db,
	product: Pick<ProductView, "defineRunId">,
): Promise<ProductDocument[]> {
	if (!product.defineRunId) return [];
	const rows = await db
		.select({
			id: artefact.id,
			type: artefact.type,
			repo: artefact.repo,
			path: artefact.path,
			commitSha: artefact.commitSha,
			contentHash: artefact.contentHash,
			ref: artefact.ref,
			title: artefact.title,
		})
		.from(approvalArtefact)
		.innerJoin(approval, eq(approval.id, approvalArtefact.approvalId))
		.innerJoin(artefact, eq(artefact.id, approvalArtefact.artefactId))
		.where(and(eq(approval.runId, product.defineRunId), eq(approval.status, "approved")))
		.orderBy(asc(artefact.repo), asc(artefact.path), desc(approval.decidedAt), desc(approval.id));
	const latest = new Map<string, ProductDocument>();
	for (const { ref, ...row } of rows) {
		const key = `${row.repo}:${row.path}`;
		if (!latest.has(key)) latest.set(key, ref === null ? row : { ...row, ref });
	}
	return [...latest.values()];
}
