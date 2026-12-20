/** foundation 归属（阶段3步骤3.4-a）：错误信息提取（ErrorMessage），零依赖纯算法叶子，不碰 I/O/env/时钟/业务实现。 */
/**
 * 错误信息提取的**单一实现**。
 *
 * 2026-11-07 审计 P2：`error instanceof Error ? error.message : String(error)` 在十余个
 * 适配器/工具/协议文件里各写了一份（部分还带 LockError 特判）。改一处口径要追着改十几处，
 * 且 `String({})` 得到 `[object Object]` 这类不可行动文本的分歧无法统一。
 */
export class ErrorMessage {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 提取人类可读错误信息。
   * @param error 任意抛出值（Error / 字符串 / 对象 / 原始值）。
   * @returns 错误信息；非 Error 值走 String 转换。
   */
  public static of(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }
    if (typeof error === 'string') {
      return error;
    }
    if (typeof error === 'object' && error !== null) {
      const message = (error as { readonly message?: unknown }).message;
      if (typeof message === 'string' && message !== '') {
        return message;
      }
    }
    return String(error);
  }
}
