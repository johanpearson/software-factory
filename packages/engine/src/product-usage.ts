// A product's notional cost to date, for its page (issue #129).
import type { UsageTotals } from "@factory/contracts";
import { product, type schema, usageRecord, workflowRun } from "@factory/db";
import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { runOfProduct } from "./cost.ts";
import { totalsColumns } from "./usage.ts";

type Db = NodePgDatabase<typeof schema>;

/** All usage attributed to one product, since it was an idea. */
export async function loadProductUsage(db: Db, productRow: { id: string }): Promise<UsageTotals> {
	const [row] = await db
		.select(totalsColumns)
		.from(usageRecord)
		.innerJoin(workflowRun, eq(workflowRun.id, usageRecord.runId))
		.innerJoin(product, runOfProduct)
		.where(eq(product.id, productRow.id));
	if (!row) throw new Error("an aggregate query returned no row");
	return row;
}
