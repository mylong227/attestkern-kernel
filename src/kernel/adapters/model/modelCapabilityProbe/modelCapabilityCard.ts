import type { ModelProbeOutcome } from "./modelProbeOutcome.ts";

/** 能力卡：一个端点/适配器组合的探针结论。 */
export interface ModelCapabilityCard {
  /** 端口名（含适配器与模型标识）。 */
  readonly model: string;
  /** 逐项探针结果。 */
  readonly probes: readonly ModelProbeOutcome[];
  /** 无 fail/error 即 true（unsupported 不阻断）。 */
  readonly ok: boolean;
}
