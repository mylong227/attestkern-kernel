import { SuccessPatternDistiller } from "../successPatternDistiller.ts";

/** 信号路由器选项。 */
export interface SignalIngestorOptions {
  /** 相变固化器端口（success 组合密度去向；缺省 = 只统计不观测）。 */
  /** 失败提案升格阈值（默认 3，透传失败模式挖掘器）。 */
  readonly failureThreshold?: number | undefined;
  /** 失败记录累积上限（默认 512；超出淘汰最旧者，有界缓冲）。 */
  readonly maxFailureRecords?: number | undefined;
  /** 成功侧蒸馏器（E1+：成功轨迹 → 工作流模板候选；缺省 = 只走固化器，行为与既有版本一致）。 */
  readonly distiller?: SuccessPatternDistiller | undefined;
}
