import type { TaintAccumulatorPort } from './taintAccumulatorPort.ts';
import type { ToolCall } from '../../tool/tool/toolCall.ts';
import type { ToolEffectClass } from './toolEffectClass.ts';
import type { TaintLevel } from './taintLevel.ts';

export type { TaintAccumulatorPort };

/**
 * 污点评估端口（阶段4-d-6-b，ADR-007 第 3 类）：CTA 的污点派生、效果类判定与
 * step-up 必要性判定的唯一入口。依赖 `node:crypto` 的实现住 kernel/security，
 * 由组合根装配；core 只认本端口。
 */
export interface TaintEvaluatorPort {
  /**
   * 新建会话级增量折叠器（每会话/每执行器一个，不复用——避免跨会话泄漏）。
   * @returns 就绪的折叠器。
   */
  accumulator(): TaintAccumulatorPort;

  /**
   * 工具调用的效果类（从意图分类映射；未知意图按 `STATE_MUTATING` 保守）。
   * @param call 工具调用。
   * @returns 效果类。
   */
  effectClassOf(call: ToolCall): ToolEffectClass;

  /**
   * 该效果类 + 污点级是否需要 step-up 回执（`READ_ONLY` 恒不需要）。
   * @param effectClass 工具效果类。
   * @param level 污点级。
   * @returns 需要时为 true。
   */
  needsStepUp(effectClass: ToolEffectClass, level: TaintLevel): boolean;
}
