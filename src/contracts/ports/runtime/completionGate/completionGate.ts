import type { VerificationSummary } from './verificationSummary.ts';

/** 回合完成闸门契约。 */
export interface CompletionGate {
  /** 闸门种类：决定「是否需要本回合改过文件」这一前置条件。 */
  readonly kind: 'status' | 'turn-end';
  /** 对账最终写入清单，无法确认归属时不得返回通过。 */
  /** 与写后和回合末检查共享同一任务的次数。 */
  /** 只读历史，不能派发或重新预占。 */
  priorIssue?(sessionId: string, includeChecklist?: boolean):
    Promise<'previous-failure' | 'pending-verification' | 'budget-unavailable' | undefined>;
  withBudget?(sessionId: string, command: string, run: (attemptId?: string) => ReturnType<NonNullable<CompletionGate['assess']>>, turnId?: string):
    ReturnType<NonNullable<CompletionGate['assess']>>;
  bindVerification?(result: VerificationSummary, paths: readonly string[] | undefined): VerificationSummary;
  /** 受控检查的结构化入口。与 verify 二选一，禁止二次派发。 */
  assess?(sessionId: string, signal?: AbortSignal | undefined, turn?: {
    readonly id: string;
    readonly bind?: (summary: VerificationSummary) => VerificationSummary;
  }): Promise<{
    readonly verification: VerificationSummary;
    /** 仅用于本次组合复验，主计划仍只接受 verification 的覆盖证据。 */
    readonly additional?: VerificationSummary;
    readonly blocker: string | undefined;
  }>;
  /** 用于复验前与最终交付前核对实际工作区。 */
  readonly observeRevision?: ((signal?: AbortSignal) => Promise<string | undefined>) | undefined;
  /**
   * 核验本会话最近一次对源码改动的验证结果。
   * @param sessionId 会话 id。
   * @returns 失败摘要；验证通过、未验证或无法验证时为 undefined。
   */
  verify(sessionId: string, signal?: AbortSignal | undefined): Promise<string | undefined>;
}
