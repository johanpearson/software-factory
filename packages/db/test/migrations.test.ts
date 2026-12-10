import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { runMigrations } from "../src/migrate.ts";
import * as schema from "../src/schema.ts";
import * as settingsSchema from "../src/settings-schema.ts";
import { connect, ownerUrl } from "./helpers.ts";

// Every file drizzle.config.ts lists.
const schemaTables = Object.values({ ...schema, ...settingsSchema })
	.flatMap((value) => (is(value, PgTable) ? [getTableConfig(value).name] : []))
	.sort();

describe("migrations", () => {
	it("create every table in the Drizzle schema, and nothing else", async () => {
		const client = await connect(ownerUrl());
		try {
			const { rows } = await client.query<{ table_name: string }>(
				"select table_name from information_schema.tables where table_schema = 'public' order by table_name",
			);
			expect(rows.map((r) => r.table_name)).toEqual(schemaTables);
		} finally {
			await client.end();
		}
	});

	it("are idempotent", async () => {
		await expect(runMigrations(ownerUrl())).resolves.toBeUndefined();
	});
});
