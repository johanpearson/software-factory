// What every engine module shares: the connection handles, the clock and the small types that
// travel with a transaction. Modules take an EngineContext instead of reaching into the class.

import type { ModelRouter } from "@factory/ai-gateway";
import type { WorkflowDefinition } from "@factory/contracts";
import type { actorTypes, schema } from "@factory/db";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type pg from "pg";
import type { ConnectionOptions, PgBoss } from "pg-boss";
import type { ArtefactReader, ArtefactResolver } from "./artefact-hosts.ts";
import type { ArtefactRepos } from "./artefact-repos.ts";

export type Db = NodePgDatabase<typeof schema>;

/** A database handle inside one transaction, plus the same connection for pg-boss to send through. */
export interface Tx {
	db: Db;
	queue: ConnectionOptions;
}

export interface Actor {
	type: (typeof actorTypes)[number];
	id: string;
}

export interface EngineLogger {
	warn(obj: object, msg: string): void;
	error(obj: object, msg: string): void;
}

export interface EngineContext {
	readonly pool: pg.Pool;
	readonly boss: PgBoss;
	readonly logger: EngineLogger;
	readonly now: () => Date;
	readonly leaseSeconds: number;
	readonly artefactResolver: ArtefactResolver | undefined;
	readonly artefactReader: ArtefactReader | undefined;
	/** Where a reported or bound artefact may live; checked before it is written (#207). */
	readonly artefactRepos: ArtefactRepos;
	/** Picks each agent step's profile and model at lease time; without one, leases carry none. */
	readonly router: ModelRouter | undefined;
	// Definition rows never change once referenced, so caching by id is safe.
	readonly definitions: Map<string, WorkflowDefinition>;
}

export interface AgentTaskJob {
	stepRunId: string;
	runId: string;
}

export type CommandResult = { applied: true } | { applied: false; reason: string };

/** Jobs for the worker to lease (issue #10). The job id is the step run id. */
export const AGENT_TASK_QUEUE = "agent_task";
export const DEADLINE_QUEUE = "step_deadline";

/** The actor for changes the engine makes on its own, such as a deadline or a lease sweep. */
export const SYSTEM: Actor = { type: "system", id: "engine" };

/** The worker that holds a step run's lease. Worker-facing commands name both. */
export interface StepHolder {
	stepRunId: string;
	workerId: string;
}
