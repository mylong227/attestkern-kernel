/** 阶段3步骤3.4-c3-a：工作流完成判定（纯判定，零运行时依赖）归位 foundation。 */
import type { AgentResult } from '../contracts/ports/runtime/agent/agentResult.ts';

/**
 * 回合、协议与工作流共用的完成判定。
 *
 * 从 `WorkflowStepResults` 抽出是为了让协议层（A2A 状态映射 / ACP 恢复原因）直接取用
 * 同一口径，而不必穿透 kernel 支撑面；纯判定不碰 I/O/env/时钟/业务实现。
 */
export class WorkflowCompletion {
  /** 未保存的挂起现场不可承诺能够恢复。 */
  public static recoveryReason(out: Pick<AgentResult, 'interrupted' | 'persisted'>): string | undefined {
    if (out.persisted === false) return '会话未保存，请先核对执行结果';
    return out.interrupted ? '会话已挂起，等待宿主裁决' : undefined;
  }

  /** 回合、协议与工作流统一判定是否可作为完成结果。 */
  public static isIncomplete(
    out: Pick<AgentResult, 'truncated' | 'aborted' | 'verificationState' | 'interrupted' | 'persisted'>,
  ): boolean {
    return this.recoveryReason(out) !== undefined || out.truncated === true
      || out.aborted === true
      || out.verificationState === 'failed'
      || out.verificationState === 'unverified';
  }
}
