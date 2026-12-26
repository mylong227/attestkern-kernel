/**
 * 检索结果条数上限（单一来源）。
 *
 * 2026-11-07 审计 P1-35：`memory_search` / `recall` 的 `limit` 只有下限没有上界——
 * 模型传 `limit: 100000` 会让检索/序列化把整库灌进上下文（且每次重传都计费）。
 * 先例是 `scratchpad` 的 `MAX_READ_K = 50`；此处收成一处供所有检索类工具共用。
 */
export class RetrievalLimits {
  /** 单次检索返回的最大条数。 */
  public static readonly MAX_K = 50;

  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 归一检索条数：非法值回落默认，合法值夹到 `[1, MAX_K]`。
   *
   * @param raw 模型传入的原始值（不可信）。
   * @param fallback 缺省条数（工具自带默认）。
   * @returns 归一后的条数。
   */
  public static clampK(raw: unknown, fallback: number): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      return fallback;
    }
    return Math.min(RetrievalLimits.MAX_K, Math.max(1, Math.floor(raw)));
  }
}
