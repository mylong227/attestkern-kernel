import { ModelCallError } from '../../../contracts/errors/modelCallError.ts';
import type { ModelUsage } from '../../../contracts/ports/model/modelUsage.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';

/**
 * 「已发生用量」的取消错误（R4/p21-2 单一出口）。
 *
 * ## 要修的真实损耗
 *
 * 取消（用户 Stop / 回合超时）路径此前把 usage 丢掉：适配器只在 `ModelCallError` 上挂用量，
 * 而取消时上抛的是裸 `AbortError`；`RetryingModel` 又在合并用量**之前**
 * `signal.throwIfAborted()`。于是每次中断一条已吐过 `message_start`（Anthropic 已计 input）
 * 或已收到 usage 末块的流，成本账本就少记一笔——`BudgetedModel.account`/`StepRunner` 的回合
 * token 预算只认 `error.usage !== undefined`，这条路径恰好永远为 undefined。
 *
 * ## 为什么继承 `ModelCallError` 且改 `name`
 *
 * 两个判据必须同时成立：
 *  - **用量要入账** ⇒ 必须是 `ModelCallError`（预算层唯一认的载体）；
 *  - **取消不是失败** ⇒ `name` 必须是 `CancelledError`（`CancelledError.is` 按 name 判定，
 *    `CircuitBreaker` 也按 name 把取消排除在失败计数之外）。若保持 `ModelCallError` 默认名，
 *    连按几次 Stop 就会把熔断器打成一段冷却期全拒绝。
 */
export class CancelledModelCallError extends ModelCallError {
  /**
   * @param message 可读原因（含「已发生的用量仍需入账」语义）。
   * @param usage 已发生的用量，尚未上报时保留未知。
   */
  public constructor(message: string, usage: ModelUsage | undefined, attempts?: number) {
    super(message, { retryable: false, usage, attempts });
    this.name = 'CancelledError';
  }

  /**
   * 失败路径的统一出口（适配器与重试层共用，避免四处各写一遍）。
   *
   *  - 已是 `ModelCallError` ⇒ 保留其结构并补上已发生用量（改造前行为）；
   *  - 取消（信号已置位）且有用量 ⇒ 换成 {@link CancelledModelCallError}（用量不丢、语义不丢）；
   *  - 其余（无用量 / 非取消）⇒ 原样返回。
   *
   * @param failure 原始失败值。
   * @param signal 本次调用的取消信号。
   * @param usage 已发生的用量（可为 undefined）。
   * @returns 交给上层上抛的值（可能已附加用量）。
   */
  public static attach(
    failure: unknown,
    signal: AbortSignal | undefined,
    usage: ModelUsage | undefined,
  ): unknown {
    if (failure instanceof ModelCallError) {
      return ModelCallError.withUsage(failure, usage);
    }
    if (usage === undefined || signal?.aborted !== true) {
      return failure;
    }
    return new CancelledModelCallError(
      `模型调用已取消（已发生的用量仍需入账）：${ErrorMessage.of(failure)}`,
      usage,
    );
  }
}
