import type { AuthZenDecision } from './authZenDecision.ts';
import type { AuthZenDecisionResponse } from './authZenDecisionResponse.ts';
import type { AuthZenFloorMode } from './authZenFloorMode.ts';

/**
 * floor 组合裁决：给出最终生效决定，并逐项保留 floor / 外部 PDP 的原始响应，
 * 让「为什么是这个决定」在审计里可复核（而不是只留一个布尔）。
 */
export interface AuthZenVerdict {
  /** 最终生效决定（enforce 模式）；evaluate-only 模式下等于 floor 决定。 */
  readonly effective: AuthZenDecision;
  /** 外部 PDP 若生效会给出的决定；外部缺失或出错时为 undefined。 */
  readonly externalWouldBe: AuthZenDecision | undefined;
  /** 实际与影子之间是否出现分歧（evaluate-only 模式的核心观测量）。 */
  readonly divergence: boolean;
  /** floor（内置不可覆盖策略）的原始响应。 */
  readonly floor: AuthZenDecisionResponse;
  /** 外部 PDP 的原始响应（未配置时为 undefined）。 */
  readonly external: AuthZenDecisionResponse | undefined;
  /** 本次组合运行的模式。 */
  readonly mode: AuthZenFloorMode;
  /** 组合层补充的理由（floor/外部理由之外，如「外部评估出错已 fail-closed」）。 */
  readonly reasons: readonly string[];
}
