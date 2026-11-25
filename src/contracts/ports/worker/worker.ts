
import type { WorkerRequest } from "./worker/workerRequest.ts";
export type { WorkerRequest } from "./worker/workerRequest.ts";
export type { WorkerResult } from "./worker/workerResult.ts";

import type { WorkerResult } from "./worker/workerResult.ts";

/**
 * @beta
 * 外部 harness worker 统一插口（claude-code / opencode）。
 */
export interface Worker {
  readonly name: string;
  run(request: WorkerRequest): Promise<WorkerResult>;
}
