import type { CancelReason } from '../../../contracts/ports/core/cancelReason.ts';

/** 取消原因分类（契约唯一声明见 `src/contracts/ports/core/cancelReason.ts`；此处为原路径再导出，调用点零改动）。 */
export type { CancelReason } from '../../../contracts/ports/core/cancelReason.ts';

/** 取消异常：throwIfAborted 抛出，catch 侧可精确识别「取消」与一般错误。 */
export class CancelledError extends Error {
  /** 取消原因（结构化分类，供 catch 侧区分「取消」与一般错误并做重试/UI 决策）。 */
  public readonly reason: CancelReason;
  public constructor(reason: CancelReason) {
    super(
      reason === 'user' ? '已取消（用户中断）' : `已取消: ${CancelledError.describeReason(reason)}`,
    );
    this.name = 'CancelledError';
    this.reason = reason;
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
