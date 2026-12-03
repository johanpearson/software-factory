import { createHash } from "node:crypto";
import { WorkflowDefinition, type WorkflowDefinitionInput } from "@factory/contracts";

/** Validates a definition and applies defaults. Throws a ZodError listing every problem. */
export function parseDefinition(input: WorkflowDefinitionInput | unknown): WorkflowDefinition {
	return WorkflowDefinition.parse(input);
}

/**
 * Hash of the definition after defaults, over JSON with sorted keys, so formatting and key
 * order do not change it but any change to behaviour does.
 */
export function hashDefinition(def: WorkflowDefinition): string {
	return createHash("sha256").update(canonicalJson(def)).digest("hex");
}

function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") {
		const entries = Object.entries(value)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
	}
	return JSON.stringify(value);
}
