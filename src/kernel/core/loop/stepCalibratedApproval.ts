/**
 * 校准放行审批端口（M45）：`ApprovalPort` 装饰器——**唯一的统计放权点**。
 *
 * ## 行为
 *
 * `decide()` 先算确定性风险分（`ToolRiskScorer`），查本效果类的共形阈值：
 * - 校准充分且 `score < threshold` ⇒ **直接放行**（不咨询内层审批——这正是放权）；
 *   放行证据经 `onRelax` 回调上交（结构化日志 / 离线重算口径见 `AutonomyCalibrator`）。
 * - 其余一切情形（未启用 / 校准不足 / 预算不可达 / 分数超阈）⇒ **逐字节透传内层端口**
 *   ——静态策略的拒绝与人工审批语义完全不变。
 *
 * ## 绝对面（本层永不放松）
 *
 * 沙箱拒绝、计划态拦截、provenance/CTA enforce、委托拒绝、显式规则 deny、提权沙箱
 * fail-closed 都在 ToolGate 的其他门禁层生效——本装饰器只作用于「审批升级」这一档，
 * 放行的调用照常经过沙箱/RBAC/监督否决。
 *
 * @param inner 被装饰的审批端口（策略层裁决）。
 */

export type { CalibratedApprovalOptions } from "./stepCalibratedApproval/calibratedApprovalOptions.ts";
export { CalibratedApprovalPort } from "./stepCalibratedApproval/calibratedApprovalPort.ts";
