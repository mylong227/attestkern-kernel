import type { EvalGateEvidenceTrajectory } from './evalGateEvidenceTrajectory.ts';

/**
 * 发布门禁的运行时证据（v2 报告的扩展段，不新增顶层子路径）。
 *
 * 原报告只有统计数据与 provenance，失败分类/轨迹评分只做汇总展示，不参与放行；
 * 本证据把两者变成**可阻断发布**的必填输入。证据来自宿主真实评测运行，
 * 内核只做形状守卫与确定性复核，不伪造轨迹。
 */

/** 发布证据：每个任务一条轨迹；缺一条即不放行。 */
export interface EvalGateEvidence {
  readonly trajectories: readonly EvalGateEvidenceTrajectory[];
}
