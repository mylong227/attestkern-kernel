import type { LoopResultObservation } from "./loopResultObservation.ts";

/** 一次观测输入：本步模型产出（空步不观测）。 */
export interface LoopObservation {
  /** 本步的工具调用序列（模型一次可发多个）。 */
  readonly toolCalls: readonly {
    readonly name: string;
    readonly arguments: Record<string, unknown>;
  }[];
  /**
   * 本步工具结果（可选）。给了才会跑 `redundant-result` 检测：
   * 长会话里最烧钱的一种病是「同一份内容被反复取回」——2026-10-13 真机会话
   * `sess_mv88ycm7_1` 对同一个文件 `read_file` 34 次、结果指纹完全相同；这类重复
   * 既不连续（exact-repeat 看不见）也不构成短周期（cycle 看不见），只能靠结果指纹识别。
   */
  readonly results?: readonly LoopResultObservation[];
  /** 本步时间戳（ms，供 wall-clock；缺省用内部单调时钟）。 */
  readonly ts?: number;
}
