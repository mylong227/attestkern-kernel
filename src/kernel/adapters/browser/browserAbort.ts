/**
 * 浏览器适配器的取消形态判定（R4/p20-6 单一实现）。
 *
 * 为什么单独成类：Playwright 与 CDP 两条引擎、工具层的 catch 都需要「这是不是取消」的判据；
 * 各写一份必然漂移（本仓「第二份手写 = 收敛信号」）。判据只看 `name`——Node 的 abort 是
 * `DOMException`（不继承 `Error`，跨 realm 的 `instanceof` 也不可用）。
 *
 * 刻意**不**把 Playwright 的 `TimeoutError` 算作取消：那是动作超时（真实失败，模型应看到
 * 可重试原因），把它当取消会让超时伪装成「用户按了停止」。
 */
export class BrowserAbort {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 该错误是否属于取消（AbortError）。
   * @param error 捕获到的值。
   * @returns 取消形态时为 true。
   */
  public static isCancellation(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return false;
    return (error as { name?: unknown }).name === 'AbortError';
  }

  /**
   * 取消时原样上抛（供各 catch 分支的第一行语义使用）。
   * @param error 捕获到的值。
   * @returns 无返回值（非取消时直接返回）。
   * @throws 原取消错误（AbortError）。
   */
  public static rethrowIfCancellation(error: unknown): void {
    if (BrowserAbort.isCancellation(error)) throw error;
  }
}
