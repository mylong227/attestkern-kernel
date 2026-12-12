import type { SourceCapability } from '../sourceCapability.ts';
import type { CapFlowAction } from "../capFlowAction.ts";

/**
 * 一次评估的公共字段（M99 review-r14 P1-3）。
 *
 * 两档都带 `action`：shadow 观测面据此可回答「若切 enforce 会产生多少确认弹框/拦截」，
 * 容量与疲劳度信号不再丢失。本接口不单独作为结论使用，只被三个分支继承。
 */
export interface CapFlowDecisionBase {
  /**
   * 命中规则的动作（M99 review-r14 P1-3，两档都带——shadow 观测面据此可回答
   * 「若切 enforce 会产生多少确认弹框/拦截」，容量与疲劳度信号不再丢失）。
   */
  readonly action?: CapFlowAction | undefined;
  /** 命中的规则 id（命中时必填）。 */
  readonly ruleId?: string | undefined;
  /** 命中的来源能力。 */
  readonly source?: SourceCapability | undefined;
  /** 人读细节（已脱敏）。 */
  readonly detail?: string | undefined;
}
