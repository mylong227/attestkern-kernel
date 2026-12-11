/**
 * 从 `catch` 的 `unknown` 抛出值里定点读取诊断字段（单一实现）。
 *
 * 为什么需要：`strict` 下 `catch (error)` 的类型是 `unknown`，而门禁脚本此前直接
 * `error.code ?? error.message` 读字段——那是隐式 `any`。本类把「非对象抛出值没有该
 * 字段」这条既有运行时语义显式写出来，调用方的插值结果与旧直读逐字一致
 * （`undefined` → 模板渲染成 `"undefined"`）。
 *
 * 纯静态类：禁止实例化。
 */
export class ThrownError {
  /** 纯静态类：禁止实例化。 */
  private constructor() {
    throw new Error('ThrownError 是纯静态类，禁止实例化');
  }

  /**
   * 读取抛出值的 `code` 字段（字符串或任意值；没有该字段 = undefined）。
   *
   * @param error `catch` 捕获的未知抛出值。
   * @returns `code` 字段值，或 undefined。
   */
  public static codeOf(error: unknown): unknown {
    return ThrownError.read(error, 'code');
  }

  /**
   * 读取抛出值的 `message` 字段（没有该字段 = undefined）。
   *
   * @param error `catch` 捕获的未知抛出值。
   * @returns `message` 字段值，或 undefined。
   */
  public static messageOf(error: unknown): unknown {
    return ThrownError.read(error, 'message');
  }

  /**
   * `code ?? message` 的模板插值口径（与旧 `any` 直读逐字一致）。
   *
   * @param error `catch` 捕获的未知抛出值。
   * @returns 可读诊断文本。
   */
  public static codeOrMessageOf(error: unknown): string {
    return String(ThrownError.codeOf(error) ?? ThrownError.messageOf(error));
  }

  /**
   * 读取字段的内部步骤（对象/函数才有字段；原始值按 JS 语义没有）。
   *
   * @param error `catch` 捕获的未知抛出值。
   * @param field 字段名。
   * @returns 字段值，或 undefined。
   */
  private static read(error: unknown, field: 'code' | 'message'): unknown {
    if (error === null || error === undefined) return undefined;
    if (typeof error !== 'object' && typeof error !== 'function') return undefined;
    if (field === 'code') return 'code' in error ? error.code : undefined;
    return 'message' in error ? error.message : undefined;
  }
}
