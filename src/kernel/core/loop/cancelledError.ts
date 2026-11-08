import type { CancelReason } from '../../../contracts/ports/core/cancelReason.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/** 取消原因分类（契约唯一声明见 `src/contracts/ports/core/cancelReason.ts`；此处为原路径再导出，调用点零改动）。 */
export type { CancelReason } from '../../../contracts/ports/core/cancelReason.ts';

/** 取消异常：throwIfAborted 抛出，catch 侧可精确识别「取消」与一般错误。 */
export class CancelledError extends Error {
  /** 取消原因（结构化分类，供 catch 侧区分「取消」与一般错误并做重试/UI 决策）。 */
  public readonly reason: CancelReason;
  public constructor(reason: CancelReason) {
    super(
      reason === 'user' ? KernelTexts.get('cancelledError.constructor.text.1') : KernelTexts.get('cancelledError.constructor.text.2', { arg0: String(CancelledError.describeReason(reason)) }),
    );
    this.name = 'CancelledError';
    this.reason = reason;
  }

  /**
   * 是否为取消异常（本仓 `CancelledError` 或同形跨包错误）。
   *
   * 2026-11-08 审计 P2：`ToolScheduler` 与 `ToolExecutionGuard` 曾各自逐字手写同一判定
   * （`instanceof` + `name === 'CancelledError'`，第二份手写 = 收敛信号），现收敛到本类唯一实现。
   * 必须同时认 `name`：跨包/跨 realm 的错误 `instanceof` 会失效，但取消语义不变。
   * @param error 捕获的异常（任意值；`undefined`/原始值安全返回 false）。
   * @returns 取消异常为 true。
   */
  public static is(error: unknown): boolean {
    if (error instanceof CancelledError) return true;
    return (
      typeof error === 'object' &&
      error !== null &&
      (error as { name?: unknown }).name === 'CancelledError'
    );
  }

  /**
   * 从 `AbortSignal.reason` 还原结构化取消原因。
   *
   * 工具执行器只拿得到 `AbortSignal`（ToolContext.signal），而取消令牌的真实原因在
   * `CancellationToken` 上；`toAbortSignal()` 已把结构化原因透传，这里负责认全五类
   * 字符串原因与 `{ custom }`，未知形状兜底 `'user'`（不谎报父级联）。
   * @param signal 已取消或未取消的信号。
   * @returns 结构化取消原因。
   */
  public static reasonOf(signal: AbortSignal): CancelReason {
    const reason: unknown = signal.reason;
    if (
      reason === 'user' ||
      reason === 'timeout' ||
      reason === 'loop-guard' ||
      reason === 'shutdown' ||
      reason === 'parent'
    ) {
      return reason;
    }
    if (
      typeof reason === 'object' &&
      reason !== null &&
      'custom' in reason &&
      typeof (reason as { custom?: unknown }).custom === 'string'
    ) {
      return { custom: (reason as { custom: string }).custom };
    }
    return 'user';
  }

  /**
   * describeReason — module-level helper moved into CancelledError.
   * @param {CancelReason} reason - reason
   * @returns {string} - result
   */
  private static describeReason(reason: CancelReason): string {
    return typeof reason === 'string' ? reason : reason.custom;
  }
}
