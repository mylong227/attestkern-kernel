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
 * 修复：计量器按 **sessionId** 存注册表，跨回合（含 resume 水合）复用同一实例。
 * 进程重启后首请求无基准（内存态，如实缺省不臆造）。
 *
 * ## 生命周期：LRU 上界是**唯一**的回收机制（有意如此）
 *
 * 本仓 resume 模型下**没有「会话终结」这一事件**——`AgentSessionRuntime.finish` 是
 * **每回合**都会走的路径（resume = open→run→finish 循环），在这里释放会把跨回合基准
 * 清掉（探针实测第二轮证伪）。因此计量器的生命周期 = 「最近活跃的 MAX_SESSIONS 个
 * 会话」，由 LRU 驱逐回收；驱逐只影响读数连续性，不影响正确性。计量器持有上一请求
 * 的逐消息序列化片段（与最后一条请求同量级），上限 64 会话的驻留是有界成本。
 */
export class SessionPrefixMeterRegistry {
  /** 注册表容量上限（LRU 驱逐最旧会话的计量器）。 */
  public static readonly MAX_SESSIONS = 64;

  /** sessionId → 计量器（Map 插入序 = LRU）。 */
  private static readonly meters = new Map<string, ContextPrefixMeter>();

  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 取（或创建）会话计量器：命中续命（LRU）。
   * @param sessionId 会话 ID。
   * @returns 该会话的计量器（跨回合同一实例）。
   */
  public static meterOf(sessionId: string): ContextPrefixMeter {
    const existing = SessionPrefixMeterRegistry.meters.get(sessionId);
    if (existing !== undefined) {
      // 命中续命（Map 插入序即 LRU 口径）。
      SessionPrefixMeterRegistry.meters.delete(sessionId);
      SessionPrefixMeterRegistry.meters.set(sessionId, existing);
      return existing;
    }
    const meter = new ContextPrefixMeter();
    SessionPrefixMeterRegistry.meters.set(sessionId, meter);
    SessionPrefixMeterRegistry.evictIfNeeded();
    return meter;
  }

  /**
   * 当前登记的会话数（观测出口）。
   * @returns 登记数。
   */
  public static size(): number {
    return SessionPrefixMeterRegistry.meters.size;
  }

  /**
   * 超上限即驱逐最旧（Map 插入序首项）。
   * @returns 无返回值。
   */
  private static evictIfNeeded(): void {
    while (SessionPrefixMeterRegistry.meters.size > SessionPrefixMeterRegistry.MAX_SESSIONS) {
      const oldest = SessionPrefixMeterRegistry.meters.keys().next();
      if (oldest.done === true) {
        return;
      }
      SessionPrefixMeterRegistry.meters.delete(oldest.value);
    }
  }
}
