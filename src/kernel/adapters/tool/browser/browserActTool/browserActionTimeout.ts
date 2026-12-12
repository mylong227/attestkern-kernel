/**
 * `browser_act.timeout_ms` 的夹紧（R4/p20-6 单一实现）。
 *
 * 模型的 `timeout_ms` 是**不可信入参**：旧实现原样透传（Playwright `timeout` / CDP 等待循环），
 * 于是 `timeout_ms: 3600000` 能让一次动作挂住一小时、占住 browser 资源域锁，而 `timeout_ms: 0`
 * 又会被 Playwright 当成「无超时」。本类把取值夹到 limits 区间：
 *  - 下界 {@link MIN_MS}：太小只会制造假失败（正常元素渲染都要几百毫秒）；
 *  - 上界取该动作在 limits 里的**声明上限**（`goto` → `loadTimeoutMs`，其余 → `actionTimeoutMs`），
 *    并以 {@link ABSOLUTE_MAX_MS} 兜底封顶——配置缺省时也不允许无界等待。
 */
export class BrowserActionTimeout {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /** 允许的最小等待（毫秒）。 */
  public static readonly MIN_MS = 100;

  /** 绝对上界（毫秒）：即使 limits 缺省也不允许单次动作无界等待。 */
  public static readonly ABSOLUTE_MAX_MS = 120_000;

  /**
   * 夹紧请求的超时。
   * @param requested `timeout_ms` 原值（不可信）。
   * @param ceilingMs 该动作的声明上限（毫秒；缺省时用绝对上界）。
   * @returns 夹紧后的毫秒数；未给（非有限数）时 undefined（沿用引擎缺省）。
   */
  public static clamp(requested: unknown, ceilingMs: number | undefined): number | undefined {
    if (typeof requested !== 'number' || !Number.isFinite(requested)) {
      return undefined;
    }
    const configured =
      ceilingMs !== undefined && Number.isFinite(ceilingMs) && ceilingMs > 0
        ? ceilingMs
        : BrowserActionTimeout.ABSOLUTE_MAX_MS;
    const upper = Math.min(
      Math.max(configured, BrowserActionTimeout.MIN_MS),
      BrowserActionTimeout.ABSOLUTE_MAX_MS,
    );
    return Math.min(Math.max(Math.floor(requested), BrowserActionTimeout.MIN_MS), upper);
  }

  /**
   * 该动作的声明上限（`limits.browser` 段）。
   * @param kind 动作类型。
   * @param limits 浏览器限额（可选）。
   * @returns 上限毫秒数；缺省时 undefined（由 {@link clamp} 用绝对上界兜底）。
   */
  public static ceilingOf(
    kind: string,
    limits: { readonly actionTimeoutMs?: number; readonly loadTimeoutMs?: number } | undefined,
  ): number | undefined {
    if (limits === undefined) return undefined;
    return kind === 'goto' ? limits.loadTimeoutMs : limits.actionTimeoutMs;
  }
}
