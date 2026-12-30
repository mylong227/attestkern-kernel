import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { BudgetDegradeSignal } from '../../contracts/ports/model/budgetDegrade/budgetDegradeSignal.ts';
import type { ModelPort } from '../../contracts/ports/model/model.ts';
import { CostBudget } from '../adapters/model/api/budget.ts';
import { CostBudgetDegradeAdapter, DEFAULT_FALLBACK_PRICE, RoutePricing, RouterEntryPricing } from '../adapters/model/install/pricing.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { log } from '../util/api/logging.ts';
import { configBuilder, type ConfigBuilder } from './configBuilder.ts';
import { KernelEnv } from './kernelEnv.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { CostBudgetProjection } from './slices/costBudgetProjection.ts';

export class BudgetModelAssembler {
  public static assemble(
    partial: AttestConfig,
    builder = configBuilder,
    policy = CostBudgetProjection.of(partial),
  ): {
    readonly costBudget: CostBudget | undefined;
    readonly budgetDegrade: BudgetDegradeSignal | undefined;
    readonly model: ModelPort;
    readonly fallbackModel: AttestConfig['fallbackModel'];
    readonly reviewerModel: ModelPort | undefined;
  } {
    const costBudget = BudgetModelAssembler.buildCostBudget(partial, policy);
    // P5 自动降档：把预算计量桥成只读端口，注入 core 消费点（守住 `core → adapters` 红线）。
    // 无预算（costBudgetUsd 未设/非正）时不构造 ⇒ budgetDegrade 恒 undefined，零行为变更。
    const budgetDegrade: BudgetDegradeSignal | undefined =
      costBudget !== undefined ? new CostBudgetDegradeAdapter(costBudget) : undefined;
    const model = builder.buildModel(partial, costBudget);
    // VER-06：独立审查模型（2026-10-21）。`ATTESTKERN_REVIEW_MODEL` 命中 modelRouter entry 时
    // 单独构造一个 ModelPort，让 reviewer 与主模型**不同源**；未配置/未命中则返回 undefined，
    // Runtime 回退到主模型（仍保持干净上下文，只是不独立）。
    const reviewerModel = BudgetModelAssembler.buildReviewerModel(partial, costBudget, builder);
    const fallbackModel = builder.buildFallback(partial.fallbackModel, costBudget);
    return { costBudget, budgetDegrade, model, fallbackModel, reviewerModel };
  }

  private static buildCostBudget(
    partial: AttestConfig,
    budget: ReturnType<typeof CostBudgetProjection.of>,
  ): CostBudget | undefined {
    if (budget.costBudgetUsd === undefined) {
      return undefined;
    }
    // P5：此前第 4 参（onExceed）恒传 `undefined` ⇒ 越硬预算时只置标记、**无任何上报**，
    // 是个「接线预留但从未接通」的死旋钮。此处接通：硬熔断记 error、软阈值记 warn，
    // 均可被日志管道 / 事件桥观测；降级决策另经 `BudgetSnapshot.degradeSuggested` 暴露。
    return new CostBudget(
      budget.costBudgetUsd,
      RoutePricing.mergeRoutePricing({
        ...Object.fromEntries((partial.modelRouter?.entries ?? []).flatMap((entry) =>
          entry.pricing === undefined ? [] : [[entry.model, RouterEntryPricing.normalize(entry.pricing)]],
        )),
        ...partial.routePricing,
      }),
      DEFAULT_FALLBACK_PRICE,
      (snapshot) => {
        log.error('budget.exceeded', {
          limitUsd: snapshot.limitUsd,
          spentUsd: Number(snapshot.spentUsd.toFixed(6)),
        });
      },
      budget.costBudgetOnExceed !== 'warn',
      budget.costBudgetSoftRatio,
      (snapshot) => {
        log.warn('budget.softExceeded', {
          limitUsd: snapshot.limitUsd,
          softLimitUsd: Number(snapshot.softLimitUsd.toFixed(6)),
          spentUsd: Number(snapshot.spentUsd.toFixed(6)),
        });
      },
      typeof budget.costBudgetOnExceed === 'object' ? budget.costBudgetOnExceed.pendingLimit : undefined,
    );
  }

  private static buildReviewerModel(
    partial: AttestConfig,
    budget: CostBudget | undefined,
    builder: ConfigBuilder,
  ): ModelPort | undefined {
    const requested = KernelEnv.raw(ENV.reviewModel)?.trim();
    if (requested === undefined || requested === '') return undefined;
    const entry = partial.modelRouter?.entries.find((candidate) => candidate.model === requested);
    if (entry === undefined) {
      log.warn('review.model.not_found', {
        requested,
        entries: partial.modelRouter?.entries.map((candidate) => candidate.model) ?? [],
      });
      return undefined;
    }
    try {
      // 与主模型同一装饰链：审查请求同样计入成本预算，并享有重试/熔断。
      return builder.decorateModel(
        builder.buildRouterAdapter(entry, partial.unconfiguredModel, partial.providerPresets),
        partial,
        budget,
      );
    } catch (error) {
      log.warn('review.model.build_failed', {
        requested,
        error: ErrorMessage.of(error),
      });
      return undefined;
    }
  }
}
