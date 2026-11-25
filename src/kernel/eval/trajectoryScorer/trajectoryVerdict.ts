import type { TrajectoryFinding } from "./trajectoryFinding.ts";

/** 轨迹评测结论。 */
export interface TrajectoryVerdict {
  /** 逐项结论（未启用的检查项不出现在 findings——absent ≠ 0）。 */
  readonly findings: readonly TrajectoryFinding[];
  /** 全部启用项通过为 true。 */
  readonly passed: boolean;
  /** 轨迹中的工具调用总数（0 = 空轨迹——如实呈现，不假装评过）。 */
  readonly calls: number;
}
