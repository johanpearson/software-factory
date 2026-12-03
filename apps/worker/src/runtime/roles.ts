import type { ToolProfileName } from "./tool-profiles.ts";

// Role to tool profile and model, from 09 §3. Roles will move to `ai/roles/` files; until then
// this table is the single place that grants a role its tools. An unknown role gets nothing.
export interface RoleSetup {
	profile: ToolProfileName;
	model: "sonnet" | "opus";
}

const ROLES: Readonly<Record<string, RoleSetup>> = {
	product_researcher: { profile: "research", model: "sonnet" },
	ux_researcher: { profile: "research", model: "sonnet" },
	product_manager: { profile: "author", model: "sonnet" },
	business_analyst: { profile: "author", model: "sonnet" },
	technical_writer: { profile: "author", model: "sonnet" },
	software_architect: { profile: "author", model: "opus" },
	frontend_developer: { profile: "develop", model: "sonnet" },
	backend_developer: { profile: "develop", model: "sonnet" },
	database_specialist: { profile: "develop", model: "sonnet" },
	qa_engineer: { profile: "develop", model: "sonnet" },
	security_engineer: { profile: "review", model: "opus" },
};

export function setupForRole(role: string): RoleSetup | undefined {
	return ROLES[role];
}
