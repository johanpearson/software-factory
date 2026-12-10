// The definition list and the rule for retiring one (issue #133). The list and the retire
// command share `retireBlocker`, so the page never offers what the command refuses.
import type { DefinitionSummary, RetireBlocker } from "@factory/contracts";
import { workflowDefinition } from "@factory/db";
import { asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "./context.ts";
import { PRODUCT_DEFINE_KEY } from "./define-product.ts";
import { OPPORTUNITY_ASSESS_KEY } from "./ideas.ts";

/** Workflows the engine starts itself; the dashboard's buttons fail if none of their versions is active. */
const FACTORY_WORKFLOWS: ReadonlySet<string> = new Set([
	OPPORTUNITY_ASSESS_KEY,
	PRODUCT_DEFINE_KEY,
]);

interface DefinitionFacts {
	key: string;
	retiredAt: Date | null;
	runCount: number;
	/** The highest version of its key that is not retired: the one a run starts on. */
	isNewestActive: boolean;
}

export function retireBlocker(facts: DefinitionFacts): RetireBlocker | null {
	if (facts.retiredAt) return null;
	if (facts.runCount > 0) return "used_by_runs";
	const keepsWorkflowStartable = facts.isNewestActive && FACTORY_WORKFLOWS.has(facts.key);
	return keepsWorkflowStartable ? "newest_of_factory_workflow" : null;
}

// Written out in full: in a single-table select drizzle drops the table name, so an interpolated
// column inside a subquery would bind to the subquery's own table.
const runCount = sql<number>`(select count(*)::int from workflow_run r
	where r.definition_id = workflow_definition.id)`;
const isNewestActive = sql<boolean>`(workflow_definition.retired_at is null
	and workflow_definition.version = (select max(d.version) from workflow_definition d
		where d.key = workflow_definition.key and d.retired_at is null))`;

/** Every definition, or the one with `onlyId`, by key and newest version first. */
export async function loadDefinitions(
	db: Db,
	filter: { onlyId?: string } = {},
): Promise<DefinitionSummary[]> {
	const rows = await db
		.select({
			id: workflowDefinition.id,
			key: workflowDefinition.key,
			version: workflowDefinition.version,
			createdAt: workflowDefinition.createdAt,
			retiredAt: workflowDefinition.retiredAt,
			runCount,
			isNewestActive,
		})
		.from(workflowDefinition)
		.where(filter.onlyId === undefined ? undefined : eq(workflowDefinition.id, filter.onlyId))
		.orderBy(asc(workflowDefinition.key), desc(workflowDefinition.version));
	return rows.map((row) => ({
		id: row.id,
		key: row.key,
		version: row.version,
		createdAt: row.createdAt.toISOString(),
		retiredAt: row.retiredAt?.toISOString() ?? null,
		runCount: row.runCount,
		retireBlocker: retireBlocker(row),
	}));
}
