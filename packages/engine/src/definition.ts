import { WorkflowDefinition, type WorkflowDefinitionInput } from "@factory/contracts";

/** Validates a definition and applies defaults. Throws a ZodError listing every problem. */
export function parseDefinition(input: WorkflowDefinitionInput | unknown): WorkflowDefinition {
	return WorkflowDefinition.parse(input);
}
