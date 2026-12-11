// The engine's front door. It owns the pool, pg-boss and the lease-sweep timer, and delegates
// every command to the module that does that job.
//
// Durability rule (CLAUDE.md): each transition, its run_event rows, any audit_event and any job
// enqueue happen in ONE transaction. pg-boss sends through the transaction's connection, so a
// rollback also drops the job. Transitions on a run are serialised by locking its row.

import type { ModelRouter } from "@factory/ai-gateway";
import { QUEUE_SCHEMA } from "@factory/db";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { ApprovalsApi } from "./approvals-api.ts";
import type { ArtefactReader, ArtefactResolver } from "./artefact-hosts.ts";
import {
	AGENT_TASK_QUEUE,
	DEADLINE_QUEUE,
	type EngineContext,
	type EngineLogger,
	SYSTEM,
} from "./context.ts";
import { DefinitionsApi } from "./definitions-api.ts";
import { IdeasApi } from "./ideas-api.ts";
import { expireLeases } from "./lease-end.ts";
import { ProductsApi } from "./products-api.ts";
import { RunsApi } from "./runs-api.ts";
import { SettingsApi } from "./settings-api.ts";
import { applyStepEvent } from "./step-events.ts";
import { transaction } from "./unit-of-work.ts";
import { UsageApi } from "./usage-api.ts";
import { WorkersApi } from "./workers-api.ts";

export interface EngineOptions {
	/** Connect as the app role. The queue schema must already be installed (`pnpm db:migrate`). */
	connectionString: string;
	logger?: EngineLogger;
	/** How often idle queue workers poll; tests lower it. */
	pollingIntervalSeconds?: number;
	/** Needed to decide any approval that is bound to artefacts; without it those fail closed. */
	artefactResolver?: ArtefactResolver;
	/**
	 * Needed to decide an opportunity acceptance gate: the verdict and score are read from the
	 * approved document. Without it that decision fails closed.
	 */
	artefactReader?: ArtefactReader;
	/**
	 * The repositories, as "owner/name", that artefacts may live in. A report or approval naming
	 * another is refused before anything is written. Absent leaves them unchecked: the API always
	 * passes it, and only tests and tools that record no artefacts leave it out.
	 */
	artefactRepos?: readonly string[];
	/** How long a lease lasts without a heartbeat. */
	leaseSeconds?: number;
	/** How often the engine looks for expired leases; 0 disables the timer (tests call it directly). */
	leaseSweepSeconds?: number;
	/**
	 * Picks each agent step's runtime profile and model when it is leased (#203). Without it a
	 * lease carries no execution and the worker fails agent steps.
	 */
	router?: ModelRouter;
	/** Clock for lease times; tests move it instead of sleeping. */
	now?: () => Date;
}

const silentLogger: EngineLogger = { warn() {}, error() {} };

function createContext(options: EngineOptions): EngineContext {
	const logger = options.logger ?? silentLogger;
	const boss = new PgBoss({
		connectionString: options.connectionString,
		schema: QUEUE_SCHEMA,
		// The app role cannot run DDL; `pnpm db:migrate` installs and upgrades the schema.
		migrate: false,
		createSchema: false,
		schedule: false,
	});
	boss.on("error", (error) => logger.error({ err: error }, "queue error"));
	return {
		pool: new pg.Pool({ connectionString: options.connectionString }),
		boss,
		logger,
		now: options.now ?? (() => new Date()),
		leaseSeconds: options.leaseSeconds ?? 60,
		artefactResolver: options.artefactResolver,
		artefactReader: options.artefactReader,
		artefactRepos: options.artefactRepos ? new Set(options.artefactRepos) : undefined,
		router: options.router,
		definitions: new Map(),
	};
}

export class WorkflowEngine {
	/** Definitions, runs, step outcomes and artefact references. */
	readonly runs: RunsApi;
	/** The definition list, and retiring a definition no run uses. */
	readonly definitions: DefinitionsApi;
	readonly approvals: ApprovalsApi;
	readonly ideas: IdeasApi;
	readonly products: ProductsApi;
	/** Enrolment, authentication and the job lease cycle. */
	readonly workers: WorkersApi;
	readonly usage: UsageApi;
	/** Worker concurrency and quiet hours, which every lease checks. */
	readonly settings: SettingsApi;
	readonly #ctx: EngineContext;
	readonly #pollingIntervalSeconds: number;
	readonly #leaseSweepSeconds: number;
	#sweepTimer: NodeJS.Timeout | undefined;

	constructor(options: EngineOptions) {
		this.#ctx = createContext(options);
		this.runs = new RunsApi(this.#ctx);
		this.definitions = new DefinitionsApi(this.#ctx);
		this.approvals = new ApprovalsApi(this.#ctx);
		this.ideas = new IdeasApi(this.#ctx);
		this.products = new ProductsApi(this.#ctx);
		this.workers = new WorkersApi(this.#ctx);
		this.usage = new UsageApi(this.#ctx);
		this.settings = new SettingsApi(this.#ctx);
		this.#pollingIntervalSeconds = options.pollingIntervalSeconds ?? 2;
		this.#leaseSweepSeconds = options.leaseSweepSeconds ?? 10;
	}

	/** Starts queue maintenance and the deadline timer handler. */
	async start(): Promise<void> {
		const { boss, logger } = this.#ctx;
		await boss.start();
		// Retries are the engine's job (a new step_run per attempt), so pg-boss must not retry.
		await boss.createQueue(AGENT_TASK_QUEUE, { retryLimit: 0 });
		await boss.createQueue(DEADLINE_QUEUE, { retryLimit: 5, retryDelay: 5, retryBackoff: true });
		await boss.work<{ stepRunId: string }>(
			DEADLINE_QUEUE,
			{ pollingIntervalSeconds: this.#pollingIntervalSeconds },
			async (jobs) => {
				for (const job of jobs) {
					const { stepRunId } = job.data;
					await transaction(this.#ctx, (tx) =>
						applyStepEvent(this.#ctx, tx, {
							stepRunId,
							actor: SYSTEM,
							event: { type: "deadline_reached", stepRunId },
						}),
					);
				}
			},
		);
		if (this.#leaseSweepSeconds <= 0) return;
		this.#sweepTimer = setInterval(() => {
			expireLeases(this.#ctx).catch((err: unknown) => logger.error({ err }, "lease sweep failed"));
		}, this.#leaseSweepSeconds * 1000);
		this.#sweepTimer.unref();
	}

	async stop(): Promise<void> {
		clearInterval(this.#sweepTimer);
		await this.#ctx.boss.stop({ graceful: true, timeout: 5_000 });
		await this.#ctx.pool.end();
	}
}
