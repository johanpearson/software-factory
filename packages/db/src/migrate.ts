import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

export const APP_ROLE = "factory_app";

const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));

/** Applies pending migrations. Connect as the owner role, not as the app role. */
export async function runMigrations(ownerConnectionString: string): Promise<void> {
	const client = new pg.Client({ connectionString: ownerConnectionString });
	await client.connect();
	try {
		await migrate(drizzle(client), { migrationsFolder });
	} finally {
		await client.end();
	}
}

/**
 * Lets the app role log in with the given password. The password comes from the environment
 * at deploy time, so it never appears in a migration file.
 */
export async function enableAppRoleLogin(
	ownerConnectionString: string,
	password: string,
): Promise<void> {
	const client = new pg.Client({ connectionString: ownerConnectionString });
	await client.connect();
	try {
		// ALTER ROLE takes no bind parameters; escapeLiteral quotes the value safely.
		await client.query(
			`ALTER ROLE ${APP_ROLE} WITH LOGIN PASSWORD ${client.escapeLiteral(password)}`,
		);
	} finally {
		await client.end();
	}
}
