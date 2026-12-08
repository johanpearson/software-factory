import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { PgBoss } from "pg-boss";

export const APP_ROLE = "factory_app";

const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));

/** Schema that holds the pg-boss job queue tables. */
export const QUEUE_SCHEMA = "pgboss";

/** Runs `work` on a connection as the owner role, and always closes it. */
async function withOwnerClient<T>(
	owner: pg.ClientConfig,
	work: (client: pg.Client) => Promise<T>,
): Promise<T> {
	const client = new pg.Client(owner);
	await client.connect();
	try {
		return await work(client);
	} finally {
		await client.end();
	}
}

/**
 * Applies pending migrations, then installs or upgrades the job queue schema. Connect as the
 * owner role, not as the app role.
 */
export async function runMigrations(ownerConnectionString: string): Promise<void> {
	const owner = { connectionString: ownerConnectionString };
	await withOwnerClient(owner, (client) => migrate(drizzle(client), { migrationsFolder }));
	await installQueueSchema(owner);
}

/**
 * pg-boss manages its own schema and upgrades it on start. The app role cannot run DDL, so
 * the owner does that here and the engine starts pg-boss with `migrate: false`. The grants run
 * every time because a pg-boss upgrade can add tables and functions.
 */
async function installQueueSchema(owner: pg.ClientConfig): Promise<void> {
	const boss = new PgBoss({
		connectionString: owner.connectionString,
		schema: QUEUE_SCHEMA,
		supervise: false,
		schedule: false,
	});
	boss.on("error", () => {
		// start() rejects on failure; this only keeps a stray event from crashing the process.
	});
	await boss.start();
	await boss.stop({ graceful: false });

	await withOwnerClient(owner, (client) =>
		client.query(`
			GRANT USAGE ON SCHEMA ${QUEUE_SCHEMA} TO ${APP_ROLE};
			GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${QUEUE_SCHEMA} TO ${APP_ROLE};
			GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${QUEUE_SCHEMA} TO ${APP_ROLE};
			GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${QUEUE_SCHEMA} TO ${APP_ROLE};
		`),
	);
}

/**
 * Lets the app role log in with the given password. The password comes from the environment
 * at deploy time, so it never appears in a migration file.
 */
export async function enableAppRoleLogin(
	ownerConnectionString: string,
	password: string,
): Promise<void> {
	await withOwnerClient({ connectionString: ownerConnectionString }, async (client) => {
		// ALTER ROLE takes no bind parameters; escapeLiteral quotes the value safely.
		await client.query(
			`ALTER ROLE ${APP_ROLE} WITH LOGIN PASSWORD ${client.escapeLiteral(password)}`,
		);
	});
}
