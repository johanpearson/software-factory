// Settings tables, kept apart from schema.ts. drizzle.config.ts lists this file too, so
// `pnpm generate` sees them.
import { sql } from "drizzle-orm";
import { boolean, check, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// The operator's worker settings: one row, seeded by its migration. Leasing locks this row, so
// the concurrency check and the lease it allows cannot race another lease (issue #55). The API
// caps concurrency at 2; the column allows more so a shared test database can lift the limit.
export const workerSettings = pgTable(
	"worker_settings",
	{
		id: boolean("id").primaryKey().default(true),
		concurrency: integer("concurrency").notNull().default(1),
		// "HH:MM" wall-clock times in quiet_time_zone; all three are set or none is.
		quietStart: text("quiet_start"),
		quietEnd: text("quiet_end"),
		quietTimeZone: text("quiet_time_zone"),
		updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
	},
	(t) => [
		check("worker_settings_single_row_ck", sql`${t.id}`),
		check("worker_settings_concurrency_ck", sql`${t.concurrency} >= 1`),
		check(
			"worker_settings_quiet_ck",
			sql`(${t.quietStart} is null) = (${t.quietEnd} is null) and (${t.quietStart} is null) = (${t.quietTimeZone} is null)`,
		),
	],
);
