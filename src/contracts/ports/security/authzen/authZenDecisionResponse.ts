import type { AuthZenDecision } from './authZenDecision.ts';
import type { AuthZenEvaluationStatus } from './authZenEvaluationStatus.ts';

/** AuthZEN 1.0 策略决策响应：决定 + 理由 + 策略版本/摘要（可复核） + 可选义务。 */
export interface AuthZenDecisionResponse {
  readonly decision: AuthZenDecision;
  readonly status: AuthZenEvaluationStatus;
  /** 人类可读理由（审计展示用，不作为机器判据）。 */
  readonly reasons: readonly string[];
  /** 策略包版本与内容摘要（同一输入下不同版本必须可解释）。 */
  readonly policyVersion: string;
  readonly policyHash: string;
  /** 义务/建议（如 rate-limit、redact、log）；执行由 PEP 侧负责。 */
  readonly obligations?: readonly string[] | undefined;
}
