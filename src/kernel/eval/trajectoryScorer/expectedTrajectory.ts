import type { ExpectedCall } from "./expectedCall.ts";

/** 参考轨迹（expected 文件反序列化形状）。 */
export interface ExpectedTrajectory {
  /** 参考调用序列（按时间序）。 */
  readonly calls: readonly ExpectedCall[];
}
