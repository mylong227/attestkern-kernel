import { AttestError, ErrorCode } from './attestError.ts';
import type { ModelUsage } from '../ports/model/modelUsage.ts';

/**
 * 成本预算耗尽错误（#S29）：硬预算熔断时抛出，fail-closed 阻止后续模型调用。
 *
 * 从 `ports/model.ts` 迁出为独立模块（P1.3 端口纯化）：`src/contracts/ports/**` 只允许接口与纯类型，
 * 不得承载 `class` 实现。原路径 `ports/model.ts` 仍以 `export` 再导出本类，调用点零改动。
 */
export class BudgetExceededError extends AttestError {
  /** 预算上限（USD）。 */
  public readonly limitUsd: number;
  /** 已花费（USD）。 */
  public readonly spentUsd: number;
  /** 被阻断的模型名。 */
  public readonly model: string;
  /** 预占被拒本身不算请求，之前已经派发的请求仍需报告。 */
  public readonly attempts: number;
  public readonly usage: ModelUsage | undefined;
  public readonly retryable = false;

  /**
   * @param message 错误信息（透传给 `AttestError`）。
   * @param info 预算快照：上限、已花费、被阻断的模型名。
   */
  public constructor(
    message: string,
    info: {
      readonly limitUsd: number; readonly spentUsd: number; readonly model: string;
      readonly attempts?: number; readonly usage?: ModelUsage | undefined;
    },
  ) {
    super(ErrorCode.BUDGET_EXCEEDED, message);
    this.limitUsd = info.limitUsd;
    this.spentUsd = info.spentUsd;
    this.model = info.model;
    this.attempts = info.attempts ?? 0;
    this.usage = info.usage;
  }

  /** 路由和重试只补充已发生的用量，保留预算终止语义。 */
  public withUsage(usage: ModelUsage | undefined, attempts: number): BudgetExceededError {
    if (usage === this.usage && attempts === this.attempts) return this;
    return new BudgetExceededError(this.message, {
      limitUsd: this.limitUsd, spentUsd: this.spentUsd, model: this.model, usage, attempts,
    });
  }
}
