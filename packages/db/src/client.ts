import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.ts";

export type Db = NodePgDatabase<typeof schema>;

export interface DbHandle {
	db: Db;
	pool: pg.Pool;
	close(): Promise<void>;
}

export function createDb(connectionString: string): DbHandle {
	const pool = new pg.Pool({ connectionString });
	return { db: drizzle(pool, { schema }), pool, close: () => pool.end() };
}
