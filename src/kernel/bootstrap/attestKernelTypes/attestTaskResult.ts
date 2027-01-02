import type { ModelAttemptRecord } from '../../../contracts/ports/model/modelAttemptRecord.ts';
import type { ModelUsageSummary } from '../../../contracts/ports/model/modelUsageSummary.ts';
import type { AgentResult } from '../../../contracts/ports/runtime/agent/agentResult.ts';
import type { ErrorCodeValue } from '../../../contracts/errors/attestError.ts';

/** 单次执行快照。交付资格只针对该轮检查的版本，不能授权后续修改。 */
export interface AttestTaskResult extends AgentResult {
  readonly status: 'needs_reconciliation' | 'waiting' | 'cancelled' | 'failed' | 'completed';
  readonly deliverable: boolean | null;
  readonly reasons: readonly string[];
  readonly persistence: 'committed' | 'failed' | 'unknown';
  /**
   * 用量读数：`tokens` 为任务级 token 总量（无读数为 null）。
   * 配置了费用预算时附带 EX-02 的按模型汇总、价目表版本与费用轨迹——
   * 已核费用与估算费用分列，缺实测用量或兜底单价的部分只能当参考，绝不混充已核。
   */
  readonly usage: {
    readonly tokens: number | null;
    readonly byModel?: readonly ModelUsageSummary[];
    readonly priceVersion?: string;
    readonly attempts?: readonly ModelAttemptRecord[];
  };
  readonly error?: {
    readonly code: ErrorCodeValue;
    readonly message: string;
    readonly retryable: false;
    readonly nextAction: 'inspect_session';
  };
}
