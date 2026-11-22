import { log } from '../../util/logger.ts';
import { SessionScopedState } from './sessionScopedState.ts';

/**
 * 会话级状态存储（Agent 实例持有；**无静态可变状态**）。
 *
 * 为什么需要 LRU：本仓 resume 模型下没有「会话终结」事件（`AgentSessionRuntime.finish`
 * 每回合都会走），因此无法在回合收尾释放；以「最近活跃的 N 个会话」为上界，
 * 驱逐最旧会话的全部状态。驱逐只影响读数/稳定集连续性，不改变正确性。
 */
export class SessionStateStore {
  /** 单个 Agent 实例内的会话状态上限。 */
  public static readonly MAX_SESSIONS = 64;

  /** sessionId → 会话状态（Map 插入序即 LRU 口径）。 */
  private readonly states = new Map<string, SessionScopedState>();

  /**
   * 取（或创建）会话状态；命中即续命。
   *
   * @param sessionId 会话 id。
   * @returns 该会话的状态实例（同一会话恒同一实例）。
   */
  public of(sessionId: string): SessionScopedState {
    const existing = this.states.get(sessionId);
    if (existing !== undefined) {
      this.states.delete(sessionId);
      this.states.set(sessionId, existing);
      return existing;
    }
    const created = new SessionScopedState();
    this.states.set(sessionId, created);
    this.evictIfNeeded();
    return created;
  }

  /**
   * 当前登记的会话数（观测/测试出口）。
   *
   * @returns 登记数。
   */
  public size(): number {
    return this.states.size;
  }

  /**
   * 清空全部会话状态（测试/宿主显式回收）。
   *
   * @returns 无返回值。
   */
  public clear(): void {
    this.states.clear();
  }

  /**
   * 超上限即驱逐最旧会话（整条状态回收）。
   *
   * @returns 无返回值。
   */
  private evictIfNeeded(): void {
    while (this.states.size > SessionStateStore.MAX_SESSIONS) {
      const oldest = this.states.keys().next();
      if (oldest.done === true) return;
      this.states.delete(oldest.value);
      log.debug('sessionState.evicted', { sessionId: oldest.value });
    }
  }
}
