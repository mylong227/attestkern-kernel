import type { TrajectoryCall } from "./trajectoryCall.ts";

/** 事件流 fold 出的轨迹投影（run 层 = 单会话单任务的有序工具调用）。 */
export interface Trajectory {
  /** 会话 id（事件流来源）。 */
  readonly sessionId: string | undefined;
  /** 有序工具调用投影。 */
  readonly calls: readonly TrajectoryCall[];
}
