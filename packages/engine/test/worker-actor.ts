import type { Actor } from "../src/index.ts";

/** The acting identity the engine records for a worker with this id. */
export const asWorker = (workerId: string): Actor => ({ type: "worker", id: workerId });
