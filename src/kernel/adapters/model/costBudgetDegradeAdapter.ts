import type { CostBudget } from './costBudget.ts';
import type { BudgetDegradeSignal } from '../../../contracts/ports/model/budgetDegrade/budgetDegradeSignal.ts';

/**
 * `CostBudget` → `BudgetDegradeSignal` 的薄桥接适配器（P5 自动降档）。
 *
 * 把 `adapters/model` 的预算计量实现桥成 `ports` 层只读端口，使 `core` 消费者
 * （`StepContextBuilder`）只依赖端口类型、不触碰适配器（守住 `core → adapters` 架构红线）。
 *
 * 无第三方依赖、fail-safe：构造时传入的 `CostBudget` 为 undefined（默认部署无预算）时，
 * `shouldDegrade` 恒返 false，消费点据此零行为变更。
 */
export class CostBudgetDegradeAdapter implements BudgetDegradeSignal {
  /** 被桥接的预算计量；undefined 时降级信号恒为假。 */
  private readonly budget: CostBudget | undefined;
  public readonly billing;

  /**
   * @param budget 成本预算计量（#S29）；undefined（未配置 `costBudgetUsd`）时降级信号恒为假。
   */
  public constructor(budget: CostBudget | undefined) {
    this.budget = budget;
    this.billing = budget && Object.freeze({
      snapshot: budget.snapshot.bind(budget),
      reconcileUsage: budget.reconcileUsage.bind(budget),
    });
  }

  /**
   * 是否应降级检索预算。
   * @returns 软阈值已越过且尚未硬熔断时为 true；无预算 / 未越软阈值 / 已硬熔断时为 false。
   */
  public get shouldDegrade(): boolean {
    return this.budget?.degradeSuggested ?? false;
  }

  /** 已花费金额（USD；M57 回合信封基线差分读数；未计量时 undefined）。 */
  public get spentUsd(): number | undefined {
    return this.budget?.spentUsd;
  }

  /** 配置的硬预算上限（USD；未配置 undefined）。 */
  public get limitUsd(): number | undefined {
    return this.budget?.limitUsd;
  }
}
