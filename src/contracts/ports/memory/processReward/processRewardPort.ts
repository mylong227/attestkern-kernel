import type { StepRewardSample } from './stepRewardSample.ts';
import type { StepRewardStats } from "./stepRewardStats.ts";

/** 过程奖励端口。 */
export interface ProcessRewardPort {
  /**
   * 记录一条步骤级样本。
   * @param sample 样本
   * @returns 无返回值
   */
  record(sample: StepRewardSample): Promise<void>;

  /**
   * 统计当前样本的校准/区分度。
   * @returns 统计快照
   */
  stats(): Promise<StepRewardStats>;

  /**
   * 按工具名给出历史通过率先验（Laplace 平滑；无样本为 0.5）。
   * @param toolName 工具名
   * @returns [0,1] 先验
   */
  predict(toolName: string): Promise<number>;
}
