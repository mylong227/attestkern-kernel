import type { EvolutionController } from "../../../contracts/ports/runtime/evolution.ts";
import { CascadeReward } from "../cascadeReward.ts";
import type { ReplayBuffer } from "../rlvrLoop.ts";
import type { RlvrCycleReport } from "./rlvrCycleReport.ts";

/** 返回包：控制器 + 回放缓冲（供后续策略更新/观测绿样本）+ 体检报告读取口。 */
export interface RlvrEvolutionBundle {
  readonly controller: EvolutionController;
  readonly buffer: ReplayBuffer;
  /** 最近一轮闭环体检报告；尚未跑过任何一轮时返回 undefined。 */
  readonly report: () => RlvrCycleReport | undefined;
  /** （S4）级联评估实例（未开 `cascade` 时为 undefined；`stats()` 供观测短路率）。 */
  readonly cascade?: CascadeReward | undefined;
}
