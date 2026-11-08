import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import { ToolCallPairs } from './toolCallPairs.ts';

/** 证据账本摘要（VER-02）。 */
export interface EvidenceSummary {
  /** 本回合是否发起过工具调用。 */
  readonly hasToolCalls: boolean;
  /** 本回合是否有成功的工具结果。 */
  readonly hasSuccessfulTool: boolean;
  /** 本回合是否产生了任何工具结果（没有结果时无法判断“全失败”）。 */
  readonly hasToolResults: boolean;
  /** 成功工具名（去重、按出现顺序）。 */
  readonly successfulTools: readonly string[];
  /** 失败工具结果条数。 */
  readonly failedTools: number;
}

/**
 * 证据账本（VER-02，2026-10-20）。
 *
 * 口径刻意保守：只把“本回合成功的工具结果”算证据；纯问答（没有工具调用）不惩罚；
 * 有工具调用但全部失败时，模型仍可给出文本，但完成状态不能是 `passed`。
 * 它不是“任务成功”的证明，只是“至少有一个可复核动作”的下限证据。
 */
export class EvidenceLedger {
  /**
   * 从本回合事件生成摘要。
   *
   * 2026-11-08 审计 P2：`callId -> name` 映射与 `tool_result` 配对原为本类手写第二份
   * （另三份在 `StepRunner` / `LongHorizonCoordinator` / `InterruptedToolCalls`，口径已漂移），
   * 现统一由 {@link ToolCallPairs} 索引；本方法只保留自己的语义——整段切片、`ok === true`
   * 才算成功、按**工具名**去重、孤儿结果不算成功证据但计入「有结果」。
   * @param events 本回合事件。
   * @returns 摘要。
   */
  public static summarize(events: readonly SessionEvent[]): EvidenceSummary {
    const pairs = ToolCallPairs.of(events);
    const successfulTools = pairs.successfulNames();
    const failedTools = pairs.nonSuccessCount();
    return {
      hasToolCalls: pairs.namedCallCount() > 0,
      hasSuccessfulTool: successfulTools.length > 0,
      hasToolResults: failedTools + successfulTools.length > 0,
      successfulTools,
      failedTools,
    };
  }

  /**
   * 本回合是否有“至少一条成功工具”的证据。
   *
   * 纯问答（无工具调用）返回 true（不惩罚没有工具的任务）；有工具调用但全部失败返回 false。
   * @param events 本回合事件。
   * @returns 可作为完成证据时为 true。
   */
  public static hasCompletionEvidence(events: readonly SessionEvent[]): boolean {
    const summary = EvidenceLedger.summarize(events);
    // 没有工具结果时无法判断（例如只记录调用的轻量 step runner）=> 不惩罚；
    // 有结果但全部失败 => 明确没有证据。
    return !summary.hasToolResults || summary.hasSuccessfulTool;
  }
}
