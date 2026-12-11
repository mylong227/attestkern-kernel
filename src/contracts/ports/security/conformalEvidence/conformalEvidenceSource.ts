import type { ConformalDecisionEvidence } from './conformalDecisionEvidence.ts';

/**
 * 共形证据源：执行层在门禁返回后按调用取走证据。
 *
 * `takeEvidence` 必须**取走即删**（一次放行只对应一条决策记录），实现需有界，
 * 防止未消费的证据在进程内滞留。
 */
export interface ConformalEvidenceSource {
  /**
   * 取走一次调用的放行证据。
   * @param sessionId 会话 id。
   * @param toolCallId 工具调用 id。
   * @returns 证据；未发生共形放行时为 undefined。
   */
  takeEvidence(sessionId: string, toolCallId: string): ConformalDecisionEvidence | undefined;

  /**
   * 丢弃某会话尚未被消费的证据（可选；执行器在每批开始调用）。
   *
   * 为什么需要：端口是进程级长生命周期的；异常/取消可能留下未消费证据，
   * 后续回合若复用同一 `toolCallId` 会把旧证据错配到新决策。
   * @param sessionId 会话 id。
   * @returns 无返回值。
   */
  discardSession?(sessionId: string): void;
}
