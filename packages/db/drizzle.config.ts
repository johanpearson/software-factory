import { defineConfig } from "drizzle-kit";

// Used only by `pnpm generate`, which diffs the schema offline; no database connection needed.
export default defineConfig({
	dialect: "postgresql",
	schema: ["./src/schema.ts", "./src/settings-schema.ts"],
	out: "./migrations",
});
