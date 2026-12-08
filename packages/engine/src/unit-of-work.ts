// One place that owns connections and transactions, so no command can forget to release a
// connection or to roll back.

import { schema } from "@factory/db";
import { drizzle } from "drizzle-orm/node-postgres";
import type pg from "pg";
import type { Db, EngineContext, Tx } from "./context.ts";

async function withClient<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
	const client = await pool.connect();
	try {
		return await fn(client);
	} finally {
		client.release();
	}
}

/** Runs a read-only query on a pooled connection, outside any transaction. */
export function read<T>(ctx: EngineContext, fn: (db: Db) => Promise<T>): Promise<T> {
	return withClient(ctx.pool, (client) => fn(drizzle(client, { schema })));
}

/**
 * Durability rule: a transition, its run_event rows, any audit_event and any job enqueue commit
 * together. pg-boss sends through the transaction's connection, so a rollback also drops the job.
 */
export function transaction<T>(ctx: EngineContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
	return withClient(ctx.pool, async (client) => {
		try {
			await client.query("BEGIN");
			const tx: Tx = {
				db: drizzle(client, { schema }),
				queue: { db: { executeSql: (text, values) => client.query(text, values) } },
			};
			const result = await fn(tx);
			await client.query("COMMIT");
			return result;
		} catch (error) {
			await client.query("ROLLBACK").catch((rollbackError: unknown) => {
				ctx.logger.warn({ err: rollbackError }, "rollback failed");
			});
			throw error;
		}
	});
}
