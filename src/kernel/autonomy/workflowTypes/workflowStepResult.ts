import type { AgentResult } from '../../../contracts/ports/runtime/agent/agentResult.ts';
import type { WorkflowStepStatus } from "../../../contracts/ports/autonomy/workflowStepStatus.ts";
import type { VerificationState } from '../../../contracts/ports/runtime/completionGate/verificationState.ts';

/**
 * @beta
 * 单步结果。
 */
export interface WorkflowStepResult {
  readonly id: string;
  /** 失败时实际回滚数与待处理清单。 */
  readonly rollback?: import('../workflowWriteSnapshot/workflowRestoreReport.ts').WorkflowRestoreReport;
  /** 只记录待恢复的会话引用，不将审批令牌写入工作流日志。 */
  readonly recovery?: Pick<AgentResult, 'sessionId' | 'interrupted' | 'persisted'> & { readonly inputHash?: string };
  readonly ok: boolean;
  readonly persisted?: boolean;
  /**
   * 步骤**终态**（2026-10-08 增补：区分「设计内跳过」与「被上游拖死」）。
   *
   * `skipped` 是作者写下的正常分支结果（不阻断下游、不使整体失败）；
   * `blocked` / `cancelled` 是故障传播（阻断下游、整体判失败）。
   * 只看 `ok` 无法区分这两种，而它们的事后处置完全相反。
   */
  readonly status: WorkflowStepStatus;
  /** 成功时的产出文本。 */
  readonly output?: string | undefined;
  /** 失败 / 跳过原因。 */
  readonly error?: string | undefined;
  /** 子智能体步数。 */
  readonly steps: number;
  /** 耗时（毫秒）。 */
  readonly durationMs: number;
  /**
   * 该步是否**因步数耗尽而截断**（2026-10-01 审计补）。
   *
   * 存在理由：`Agent.resultOf` 专门透出 `truncated`/`aborted`，就是为了让调用方不要把
   * 「跑满预算」读成「任务完成」。`SubagentTool.render` 已按此标注，而工作流步骤原先无条件
   * `ok: true` —— 于是步数耗尽后返回的兜底摘要会被当成真实产出，沿 DAG 注入下游 prompt。
   */
  readonly truncated?: boolean | undefined;
  /** 该步是否被失控熔断 / 取消（同 `truncated`，不可读成完成）。 */
  readonly aborted?: boolean | undefined;
  /**
   * 该步子代理回合的**验证状态**（2026-11-08 审计 P2，与 `AgentResult.verificationState` 同源）。
   *
   * 存在理由：子代理可能带着 `failed`（完成闸门/VRR-Stop 判定未通过）或 `unverified`
   * （完成闸门已用过、二次宣告无法再核验）收尾，而工作流步骤此前硬编码 `ok:true, status:'done'`
   * 并**丢掉**这个字段——失败/未验证步骤的文本被当作已确认事实注入下游 prompt，
   * 假完成沿 DAG 传播。`unverified` **不得**读成验证通过。
   */
  readonly verificationState?: VerificationState | undefined;
  /** 实时步骤结果。旧日志重放时无结构化证据，不得从 done 伪造验证成功。 */
  readonly verification?: AgentResult['verification'];
  readonly review?: AgentResult['review'];
  /** 仅在复用步骤时展示旧版记录。与本轮实时验证、审查分开。 */
  readonly historicalEvidence?: import('../../../contracts/ports/autonomy/workflowHistory.ts').WorkflowHistory;
  /** 该步子代理回合累计模型 token 用量（工作流据此聚合派生成本；缺省＝模型未上报）。 */
  readonly usageTokens?: number | undefined;
}
