import type { AnthropicWireMessage } from "./anthropicWireMessage.ts";

/** 断点规划结果。 */
export interface AnthropicBreakpointPlan {
  /** 带断点的 wire 消息数组（未命中断点的消息保持原引用，不复制）。 */
  readonly messages: readonly AnthropicWireMessage[];
  /** 实际打出的消息侧断点数（不含 system 那一个）。 */
  readonly messageBreakpoints: number;
  /** 是否给 system 保留了一个断点（`system` 已剥离且非空时为 true）。 */
  readonly systemBreakpoint: boolean;
}
