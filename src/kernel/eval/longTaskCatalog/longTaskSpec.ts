/** 一个长任务定义（对应 `scripts/eval/long-tasks/tasks/<id>.json`）。 */
export type { LongTaskTier } from "./longTaskTier.ts";
import type { LongTaskTier } from "./longTaskTier.ts";

export interface LongTaskSpec {
  /** 任务 id（同时是 fixture 目录名；`^[a-z0-9][a-z0-9-]{0,63}$`）。 */
  readonly id: string;
  /** 发给模型的提示（必须自带可机械验收的目标）。 */
  readonly prompt: string;
  /** fixture 仓库目录名（`scripts/eval/long-tasks/fixtures/<repo>`）。 */
  readonly repo: string;
  /** 机械验收命令（在隔离仓库里执行；退出码 0 才算通过）。 */
  readonly verifyCommand: string;
  /** 必须存在的文件（相对隔离仓库根；存在性只是必要条件，行为由 verifyCommand 判定）。 */
  readonly expectedFiles: readonly string[];
  /** 单次运行的墙钟超时（毫秒）。 */
  readonly timeoutMs: number;
  /** 单次运行的 token 预算（透传 `--turn-token-budget`）。 */
  readonly maxTokens: number;
  /** 难度分档（缺省 L1——旧任务 JSON 无此字段时自动归基线档）。 */
  readonly tier: LongTaskTier;
  /**
   * 人类完成该任务的预估时长（分钟，R5 时间窗口径）：METR 时间横轴的换算基数。
   * 缺省 undefined＝未标注（时间窗统计按「有标注样本」分桶，不臆造）。
   */
  readonly humanMinutes?: number | undefined;
}
