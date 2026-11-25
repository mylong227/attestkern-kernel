import { LoopGuard } from "../../loop/loopGuard.ts";
import { TurnCostEnvelope } from "../../loop/turnCostEnvelope.ts";

/** 回合策略输入（所有可调项集中在此）。 */
export interface TurnPolicyInput {
  /** 步数上限；0/负数表示不限（终止由收敛/预算/护栏/取消决定）。 */
  readonly maxSteps: number;
  /** 回合 token 硬预算（0 = 关闭）。 */
  readonly tokenBudget?: number | undefined;
  /** 软 token 预算（0 = 关闭）：只提醒收尾，不停止步进。 */
  readonly softTokenBudget?: number | undefined;
  /** 回合成本信封（可选；与 token 预算独立计量）。 */
  readonly turnCostEnvelope?: TurnCostEnvelope | undefined;
  /** 失控检测器（可选）：重复调用 / 循环模式 / wall-clock。 */
  readonly loopGuard?: LoopGuard | undefined;
}
