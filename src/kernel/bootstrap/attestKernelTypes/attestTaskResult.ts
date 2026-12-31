import type { AgentResult } from '../../../contracts/ports/runtime/agent/agentResult.ts';
import type { ErrorCodeValue } from '../../../contracts/errors/attestError.ts';

/** 单次执行快照。交付资格只针对该轮检查的版本，不能授权后续修改。 */
export interface AttestTaskResult extends AgentResult {
  readonly status: 'needs_reconciliation' | 'waiting' | 'cancelled' | 'failed' | 'completed';
  readonly deliverable: boolean | null;
  readonly reasons: readonly string[];
  readonly persistence: 'committed' | 'failed' | 'unknown';
  readonly usage: { readonly tokens: number | null };
  readonly error?: {
    readonly code: ErrorCodeValue;
    readonly message: string;
    readonly retryable: false;
    readonly nextAction: 'inspect_session';
  };
}
