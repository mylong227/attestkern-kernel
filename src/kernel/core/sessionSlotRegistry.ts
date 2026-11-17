/**
 * 会话槽位注册表（M92 引入 / M93 泛化）——按 **(runtime 作用域, sessionId, 槽位名)**
 * 三级键的有界跨回合状态驻留。消费者：前缀计量器（M92）、工具暴露稳定集（M93）。
 *
 * ## 为什么必须有它（探针实测暴露的测量架构缺口，2026-11-17）
 *
 * 跨回合遥测状态（前缀计量器、稳定工具集）此前由每回合新建的宿主对象持有
 * （`StepContextBuilder` 随 `StepRunner` 每回合构造）——「相邻请求」「稳定可见集」的
 * 生命周期实际只有单回合：每回合首请求永远无基准、可见集每回合重算。
 * `scripts/eval/prefixStabilityProbe.mjs` 实测确认：多回合会话逐请求读数呈
 * null→值→null→值 交替（工具步恒 null）。
 *
 * ## 生命周期：LRU 上界是**唯一**的回收机制（有意如此）
 *
 * 本仓 resume 模型下**没有「会话终结」事件**——`AgentSessionRuntime.finish` 是
 * **每回合**都会走的路径（resume = open→run→finish 循环），在这里释放会把跨回合
 * 状态清掉（探针第二轮证伪）。因此槽位生命周期 = 「该作用域内最近活跃的
 * MAX_SESSIONS_PER_SCOPE 个会话」，由 LRU 驱逐回收（驱逐回收该会话的**全部**槽位）；
 * 驱逐只影响读数/稳定集连续性。
 *
 * ## 隔离与回收
 *
 * - **runtime 作用域**（WeakMap 外层键）：同进程多个 Runtime 实例（宿主 + 嵌入方/测试装配）
 *   各自独立，互不串状态；runtime 被释放时其槽位随 WeakMap 自动回收。
 * - **槽位内容自足有界**：前缀计量器持有上一请求的**文本面**序列化片段（已剥离
 *   images/files base64）；稳定工具集是名字数组。二者与请求量同阶，64 会话 × 单会话
 *   少量槽位的驻留是有界成本。
 */
import { log } from '../util/logger.ts';

export class SessionSlotRegistry {
  /** 单个 runtime 作用域内的会话槽位上限（LRU 驱逐最旧会话的全部槽位）。 */
  public static readonly MAX_SESSIONS_PER_SCOPE = 64;

  /** 槽位名：前缀计量器（M92）。 */
  public static readonly SLOT_PREFIX_METER = 'prefixMeter';
  /** 槽位名：工具暴露稳定集（M93）。 */
  public static readonly SLOT_TOOL_PLAN = 'toolPlan';

  /** runtime 作用域（WeakMap：runtime 被回收时其槽位一并回收）→ sessionId → (槽位名 → 值)。 */
  private static readonly scopes = new WeakMap<object, Map<string, Map<string, unknown>>>();

  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 取（或创建）会话槽位：命中续命（LRU，按会话整体续命）。
   * @param runtimeScope runtime 组合根对象（作用域隔离键；同实例同桶）。
   * @param sessionId 会话 ID。
   * @param slot 槽位名（同类多状态按名共存，互不覆盖）。
   * @param create 槽位缺席时的构造（每槽位至多调用一次）。
   * @returns 该槽位（跨回合同一实例）。
   */
  public static slotOf<T>(
    runtimeScope: object,
    sessionId: string,
    slot: string,
    create: () => T,
  ): T {
    let bySession = SessionSlotRegistry.scopes.get(runtimeScope);
    if (bySession === undefined) {
      bySession = new Map<string, Map<string, unknown>>();
      SessionSlotRegistry.scopes.set(runtimeScope, bySession);
    }
    let slots = bySession.get(sessionId);
    if (slots !== undefined) {
      // 命中续命（Map 插入序即 LRU 口径，按会话整体续命）。
      bySession.delete(sessionId);
      bySession.set(sessionId, slots);
    } else {
      slots = new Map<string, unknown>();
      bySession.set(sessionId, slots);
      SessionSlotRegistry.evictIfNeeded(bySession);
    }
    const existing = slots.get(slot);
    if (existing !== undefined) {
      return existing as T;
    }
    const value = create();
    slots.set(slot, value);
    return value;
  }

  /**
   * 当前登记的（作用域内）会话数（观测出口）。
   * @param runtimeScope runtime 组合根对象。
   * @returns 该作用域的登记数。
   */
  public static sizeOf(runtimeScope: object): number {
    return SessionSlotRegistry.scopes.get(runtimeScope)?.size ?? 0;
  }

  /**
   * 作用域内超上限即驱逐最旧会话（Map 插入序首项；其全部槽位一并回收）。
   * @param bySession 该作用域的会话表。
   * @returns 无返回值。
   */
  private static evictIfNeeded(bySession: Map<string, Map<string, unknown>>): void {
    while (bySession.size > SessionSlotRegistry.MAX_SESSIONS_PER_SCOPE) {
      const oldest = bySession.keys().next();
      if (oldest.done === true) {
        return;
      }
      // M93 三轮 P3-7：驱逐让该会话的计量基准/稳定集从零起算（杠杆本要消灭的断裂
      // 形态）——留一条可观测日志，避免静默重置无从归因。
      log.debug('sessionSlot.evicted', { sessionId: oldest.value });
      bySession.delete(oldest.value);
    }
  }
}
