import { LoopGuard } from '../loop/loopGuard.ts';
import { TurnCostEnvelope } from '../loop/turnCostEnvelope.ts';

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

/**
 * 回合策略值对象：把「步数 / 预算 / 成本信封 / 失控护栏」收成一个不可变对象。
 *
 * 2026-11-22 收敛：这些字段此前散落在 `TurnRunnerOptions`（19 个可选装配项）里，
 * 回合行为实际是它们的笛卡尔积。现在策略与协作对象分离：
 *  - `TurnPolicy` = 本回合允许做什么（预算/上限/护栏）；
 *  - `TurnServices` = 本回合可用哪些协作对象（持久化/变更/记忆/检查点）；
 *  - `TurnCompletionServices` = 完成判定相关端口（闸门/审查/待办/失败台账）。
 *
 * 缺省值在 `TurnPolicy.of` 一处归一：token 预算缺省 0（关闭），不臆造上限。
 */
export class TurnPolicy {
  private constructor(
    /** 步数上限；0/负数表示不限。 */
    public readonly maxSteps: number,
    /** 回合 token 硬预算；0 表示关闭。 */
    public readonly tokenBudget: number,
    /** 软 token 预算；0 表示关闭。 */
    public readonly softTokenBudget: number,
    /** 回合成本信封；undefined 表示关闭。 */
    public readonly turnCostEnvelope: TurnCostEnvelope | undefined,
    /** 失控检测器；undefined 表示关闭。 */
    public readonly loopGuard: LoopGuard | undefined,
  ) {}

  /**
   * 由输入构造策略（缺省值在此归一）。
   *
   * @param input 策略输入。
   * @returns 不可变策略对象。
   */
  public static of(input: TurnPolicyInput): TurnPolicy {
    return new TurnPolicy(
      input.maxSteps,
      input.tokenBudget ?? 0,
      input.softTokenBudget ?? 0,
      input.turnCostEnvelope,
      input.loopGuard,
    );
  }
}
