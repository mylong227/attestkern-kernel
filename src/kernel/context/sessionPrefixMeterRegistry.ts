import { ContextPrefixMeter } from './contextPrefixMeter.ts';

/**
 * 会话级前缀计量器注册表（M92）——让「相邻请求前缀复用率」真正跨回合。
 *
 * ## 为什么必须有它（探针实测暴露的测量架构缺口，2026-11-17）
 *
 * `ContextPrefixMeter` 此前由 `StepContextBuilder` **每回合新建**（`StepRunner` 每回合构造），
 * 口径虽写「相邻两次请求」，实际生命周期只有**单回合**：每回合首请求永远无基准（undefined），
 * 跨回合复用率——provider 缓存命中最大的那一块——**从未被测量**。M88 的 tools 复用率
 * 同理（回合内 tools 本就稳定 ⇒ 信号近乎恒 1）。`scripts/eval/prefixStabilityProbe.mjs`
 * 实测确认：多回合会话逐请求读数呈 null→值→null→值 交替（工具步恒 null）。
 *
 * 修复：计量器按 **(runtime 作用域, sessionId)** 两级键存注册表，跨回合（含 resume 水合）
 * 复用同一实例。进程重启后首请求无基准（内存态，如实缺省不臆造）。
 *
 * ## 生命周期与隔离（二轮 review 收口）
 *
 * - **runtime 作用域**（WeakMap 外层键）：同进程多个 Runtime 实例（宿主 + 嵌入方/测试装配）
 *   各自独立，互不串读数；runtime 被释放时其计量器随 WeakMap 自动回收——无跨实例驻留。
 * - **LRU 上界是唯一的回收机制（有意如此）**：本仓 resume 模型下**没有「会话终结」事件**——
 *   `AgentSessionRuntime.finish` 是**每回合**都会走的路径（resume = open→run→finish 循环），
 *   在这里释放会把跨回合基准清掉（探针第二轮证伪）。因此每个作用域内计量器生命周期 =
 *   「最近活跃的 MAX_SESSIONS_PER_SCOPE 个会话」，由 LRU 驱逐回收；驱逐只影响读数连续性。
 *   计量器持有上一请求的**文本面**序列化片段（`ContextPrefixMeter.serialize` 已剥离
 *   images/files 的 base64），64 会话 × 文本面的驻留是有界成本。
 */
export class SessionPrefixMeterRegistry {
  /** 单个 runtime 作用域内的会话计量器上限（LRU 驱逐最旧）。 */
  public static readonly MAX_SESSIONS_PER_SCOPE = 64;

  /** runtime 作用域（WeakMap：runtime 被回收时其计量器一并回收）→ 会话计量器。 */
  private static readonly scopes = new WeakMap<object, Map<string, ContextPrefixMeter>>();

  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 取（或创建）会话计量器：命中续命（LRU）。
   * @param runtimeScope runtime 组合根对象（作用域隔离键；同实例同桶）。
   * @param sessionId 会话 ID。
   * @returns 该会话的计量器（跨回合同一实例）。
   */
  public static meterOf(runtimeScope: object, sessionId: string): ContextPrefixMeter {
    let bySession = SessionPrefixMeterRegistry.scopes.get(runtimeScope);
    if (bySession === undefined) {
      bySession = new Map<string, ContextPrefixMeter>();
      SessionPrefixMeterRegistry.scopes.set(runtimeScope, bySession);
    }
    const existing = bySession.get(sessionId);
    if (existing !== undefined) {
      // 命中续命（Map 插入序即 LRU 口径）。
      bySession.delete(sessionId);
      bySession.set(sessionId, existing);
      return existing;
    }
    const meter = new ContextPrefixMeter();
    bySession.set(sessionId, meter);
    SessionPrefixMeterRegistry.evictIfNeeded(bySession);
    return meter;
  }

  /**
   * 当前登记的（作用域内）会话数（观测出口）。
   * @param runtimeScope runtime 组合根对象。
   * @returns 该作用域的登记数。
   */
  public static sizeOf(runtimeScope: object): number {
    return SessionPrefixMeterRegistry.scopes.get(runtimeScope)?.size ?? 0;
  }

  /**
   * 作用域内超上限即驱逐最旧（Map 插入序首项）。
   * @param bySession 该作用域的会话表。
   * @returns 无返回值。
   */
  private static evictIfNeeded(bySession: Map<string, ContextPrefixMeter>): void {
    while (bySession.size > SessionPrefixMeterRegistry.MAX_SESSIONS_PER_SCOPE) {
      const oldest = bySession.keys().next();
      if (oldest.done === true) {
        return;
      }
      bySession.delete(oldest.value);
    }
  }
}
