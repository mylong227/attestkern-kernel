import type { VerificationState } from '../../../contracts/ports/runtime/completionGate/verificationState.ts';
import type { VerificationSummary } from '../../../contracts/ports/runtime/completionGate/verificationSummary.ts';
import type { ReviewSummary } from '../../../contracts/ports/runtime/completionGate/reviewSummary.ts';
import type { PendingRequest } from '../../../contracts/ports/runtime/agent/pendingRequest.ts';

/** 回合运行结果。 */
export interface TurnOutcome {
  readonly steps: number;
  readonly finalText?: string | undefined;
  /** 本回合累计模型 token 用量（V2.1；模型未上报 usage 时为 0）。 */
  readonly usageTokens: number;
  /** 是否因**步数耗尽**而收尾（未自然收敛）——调用方据此区分「完成」与「被截断」。 */
  readonly truncated: boolean;
  /** 是否因**失控熔断**而中断（同属「没做完」）。 */
  readonly aborted: boolean;
  /**
   * 本回合的**验证状态**（G3-V2，2026-10-03）：`not-run` / `failed` / `unverified`。
   *
   * 存在理由：完成闸门每回合至多跑一次，二次宣告完成会被放行——若不给这个字段，
   * 上层（子代理 / 工作流 / UI）只能把"放行"读成"验证通过"，正是假完成的落点。
   * `'unverified'` **不得**读成通过。缺省（undefined）＝ 未上报（兼容既有实现与测试）。
   */
  readonly verificationState?: VerificationState | undefined;
  readonly verification?: VerificationSummary;
  readonly review?: ReviewSummary;
  /**
   * 本回合是否以**挂起**收尾（R1 一等 interrupt/resume）：等待审批/提问/提权等外部裁决。
   * 挂起不是「没做完」（truncated/aborted 均为 false），宿主经 resume 注入结论续跑。
   * 缺省 undefined/false ＝ 非挂起（兼容既有实现与测试）。
   */
  readonly interrupted?: boolean | undefined;
  /** 挂起时的待裁决项（`interrupted:true` 时非空；其余情形缺省 undefined）。 */
  readonly pendingRequests?: readonly PendingRequest[] | undefined;
  /**
   * 回合**结构化停止原因**（P3 可观测性）：`converged` / `max_steps` / `token_budget` /
   * `usd_budget` / `cost_envelope` / `loop_guard` / `empty_stall` / `approval_suspended`。
   * 由 run 循环的
   * 各退出分支赋值（`TurnStopReason` 常量单一事实源），经 `AgentResult.stopReason` 透出。
   * 缺省 undefined ＝ 未上报（兼容既有实现与测试）。
   */
  readonly stopReason?: string | undefined;
}

/** 回合停止原因的机读常量（单一事实源；`TurnOutcome.stopReason` 与 `AgentResult.stopReason` 共用）。 */
export const TurnStopReason = {
  /** 模型产出结论自然收敛。 */
  converged: 'converged',
  /** 显式步数上限耗尽。 */
  maxSteps: 'max_steps',
  /** 回合 token 硬预算熔断。 */
  tokenBudget: 'token_budget',
  /**
   * 全局 USD 预算熔断（`BudgetExceededError`，成本熔断）。
   *
   * 与 `token_budget` **必须分开**（R3-U1）：前者处置是「加预算/换更便宜的模型」，
   * 后者是「token 预算配小了」——混记会让评测回执与运维归因到错误的一侧。
   */
  usdBudget: 'usd_budget',
  /** 回合成本信封（USD）熔断。 */
  costEnvelope: 'cost_envelope',
  /** LoopGuard 失控熔断。 */
  loopGuard: 'loop_guard',
  /** 连续空响应止损。 */
  emptyStall: 'empty_stall',
  /** 审批等待挂起（R1）。 */
  approvalSuspended: 'approval_suspended',
} as const;

