/**
 * 前缀稳定性度量（无第三方依赖）。
 *
 * 物理事实：上游 KV / prompt 缓存**只复用字节级公共前缀**。
 * 因此「下一轮请求与已缓存前缀的公共前缀占比」= 缓存命中率的上确界。
 *
 * 本模块只保留两个被生产消费的口径：
 *  - `commonPrefixLength`（`ContextPrefixMeter` 逐片段累加）；
 *  - `prefixReuse`（`CacheMissAttributionAnalyst` 归因）。
 *
 * 2026-11-22 收敛：删除了 `buildStablePrompt` / `injectVolatile` / `jitterSegments` /
 * `measurePrefixStability` 等只服务历史实验、无生产调用者的模拟方法（约 −120 行）。
 */

/**
 * 前缀稳定性度量器。
 *
 * 无状态、无 IO：同一实例可并发复用（静态门面委托默认实例）。
 */
export class PrefixStability {
  /** 字节级公共前缀长度（UTF-16 code unit 计）。 */
  public commonPrefixLength(a: string, b: string): number {
    const limit = Math.min(a.length, b.length);
    let index = 0;
    while (index < limit && a.charCodeAt(index) === b.charCodeAt(index)) {
      index += 1;
    }
    return index;
  }

  /**
   * 前缀复用率：以 `cached` 为已缓存前缀时，`incoming` 能复用的比例。
   * 定律：prefixReuse(x, x) ≡ 1；prefixReuse 对第二参数非递减于公共前缀。
   */
  public prefixReuse(cached: string, incoming: string): number {
    if (cached.length === 0) {
      return 1;
    }
    return this.commonPrefixLength(cached, incoming) / cached.length;
  }

  /** 字节级公共前缀长度（UTF-16 code unit 计）。 */
  public static commonPrefixLength(a: string, b: string): number {
    return prefixStability.commonPrefixLength(a, b);
  }

  /**
   * 前缀复用率：以 `cached` 为已缓存前缀时，`incoming` 能复用的比例。
   * 定律：prefixReuse(x, x) ≡ 1；prefixReuse 对第二参数非递减于公共前缀。
   */
  public static prefixReuse(cached: string, incoming: string): number {
    return prefixStability.prefixReuse(cached, incoming);
  }
}

/** 默认实例（静态门面委托目标）。 */
const prefixStability = new PrefixStability();
