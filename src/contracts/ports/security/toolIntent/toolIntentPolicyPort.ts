import type { ToolCall } from '../../tool/tool/toolCall.ts';
import type { ToolIntentDecision } from './toolIntentDecision.ts';

/**
 * 工具意图策略端口（阶段4-d-7，ADR-007）。
 *
 * 意图策略实例由组合根按注入的 mode 构造（mode 属启动期解析，env 只在组合根读取）；
 * core 门禁只认本端口，不现场 `new` 具体实现。缺省不注入 = 策略关闭（全放行，
 * 与 `mode=off` 同语义，零行为变更）。
 */
export interface ToolIntentPolicyPort {
  /**
   * 评估一次工具调用。
   * @param call 工具调用。
   * @returns 决策（含意图与理由）。
   */
  evaluate(call: ToolCall): ToolIntentDecision;
}
