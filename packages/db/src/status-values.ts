// The allowed values of each status and kind column. Columns are text with CHECK constraints built
// from these lists (see schema.ts), and the engine and contracts read the same lists.
export const runStatuses = [
	"pending",
	"running",
	"waiting_approval",
	// Cancel requested; waiting for the worker to stop the active step (cooperative cancel).
	"cancelling",
	"succeeded",
	"failed",
	// The operator said no at an approval. A normal outcome, so not a failure.
	"rejected",
	"cancelled",
] as const;

export const stepStatuses = [
	"pending",
	"queued",
	"running",
	"waiting_approval",
	"succeeded",
	"failed",
	"cancelled",
	// Stopped by a usage limit; the engine queues a fresh attempt. Not a failure.
	"paused",
] as const;

// docs/phase-0/07-lifecycle-and-approvals.md §4
export const approvalKinds = [
	"stage_gate",
	"merge",
	"capability_trust",
	"sensitive_permission",
	"destructive_operation",
	"budget_exceed",
	"infrastructure_change",
	"production_deploy",
] as const;

export const approvalStatuses = [
	"pending",
	"approved",
	"rejected",
	"changes_requested",
	// The referenced artefacts changed after the request; a new approval is requested.
	"invalidated",
	"expired",
	// The run was cancelled while the approval was pending; nobody decided.
	"cancelled",
] as const;

export const ideaStatuses = ["captured", "assessing", "accepted", "rejected"] as const;
export const productStatuses = ["draft", "defining", "defined"] as const;
export const riskLevels = ["low", "medium", "high"] as const;
export const actorTypes = ["operator", "worker", "system"] as const;
export const billingTypes = ["subscription", "metered"] as const;
export const leaseEndReasons = [
	"completed",
	"failed",
	"expired",
	"cancelled",
	"revoked",
	"paused",
] as const;
