import type { ModelPort } from './modelPort.ts';
import type { ModelRequest } from './modelRequest.ts';
import type { ModelOutput } from './modelOutput.ts';

/** Host-owned invocation boundary for auxiliary calls charged to the current turn. */
export type ModelInvoker = (model: ModelPort, request: ModelRequest) => Promise<ModelOutput>;
