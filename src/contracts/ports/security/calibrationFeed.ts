/**
 * 校准观测端口（M45，contracts 面）：向校准运行时上报「一次门禁放行的调用最终如何收场」。
 *
 * 数据语义：`adverse=1` = 不利（执行失败 / 审批被拒），`adverse=0` = 完成。
 * parse-error / 委托拒绝 / 取消等结构性路径**不调用本端口**（它们不是「放权是否明智」的样本）。
 *
 * 契约层只声明形状；实现住 kernel（`CalibratedApprovalPort`），组合根把它经
 * `ResolvedConfig.calibratedApproval` 下发给执行层。
 */
import type { ToolCall } from '../tool/tool/toolCall.ts';

export interface CalibrationFeed {
  /**
   * 上报一次调用的二元结果（分数与效果类由实现按调用特征内部计算——保证口径单一）。
   * @param call 已到达执行（或被审批拒绝）的工具调用。
   * @param adverse 1 = 不利（执行失败 / 审批被拒）；0 = 完成。
   * @returns 无返回值。
   */
  observeCall(call: ToolCall, adverse: 0 | 1): void;
}
export type { CalibratedAutonomyPort } from "./calibrationFeed/calibratedAutonomyPort.ts";
