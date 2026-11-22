import { log } from '../../util/logger.ts';
import type { Session } from './session.ts';
import { Session as SessionAggregate } from './session.ts';
import type { SessionScopedState } from './sessionScopedState.ts';

/**
 * 会话存储（Agent 实例持有；**无静态可变状态**）。
 *
 * 2026-11-22 架构收敛：Map 里存的不再是裸 `SessionScopedState`，而是 `Session` 聚合
 * （身份 + 状态 + 回合计数 + 关闭标记）。`of()` 保留原有返回值（状态）以兼容既有调用点；
 * 新代码用 `sessionOf()` 拿聚合，`clear()`/LRU 驱逐会真正 `close()` 会话。
 *
 * 为什么需要 LRU：本仓 resume 模型下没有「会话终结」事件（`AgentSessionRuntime.finish`
 * 每回合都会走），因此无法在回合收尾释放；以「最近活跃的 N 个会话」为上界，驱逐最旧会话
 * 的全部状态。驱逐只影响读数/稳定集连续性，不改变正确性。
 */
export class SessionStateStore {
  /** 单个 Agent 实例内的会话状态上限。 */
  public static readonly MAX_SESSIONS = 64;

  /** sessionId → 会话聚合（Map 插入序即 LRU 口径）。 */
  private readonly sessions = new Map<string, Session>();

  /**
   * 取（或创建）会话聚合；命中即续命。
   *
   * @param sessionId 会话 id。
   * @returns 该会话的聚合实例（同一会话恒同一实例，除非被驱逐后重建）。
   */
  public sessionOf(sessionId: string): Session {
    const existing = this.sessions.get(sessionId);
    if (existing !== undefined) {
      this.sessions.delete(sessionId);
      this.sessions.set(sessionId, existing);
      existing.touch();
      return existing;
    }
    const created = new SessionAggregate(sessionId);
    this.sessions.set(sessionId, created);
    this.evictIfNeeded();
    return created;
  }

  /**
   * 取（或创建）会话状态；兼容既有调用点。
   *
   * @param sessionId 会话 id。
   * @returns 该会话的跨回合状态实例。
   */
  public of(sessionId: string): SessionScopedState {
    return this.sessionOf(sessionId).state;
  }

  /**
   * 关闭并移除指定会话（幂等）。
   *
   * @param sessionId 会话 id。
   * @returns 原先存在且本次关闭时为 true。
   */
  public close(sessionId: string): boolean {
    const existing = this.sessions.get(sessionId);
    if (existing === undefined) return false;
    this.sessions.delete(sessionId);
    return existing.close();
  }

  /**
   * 当前登记的会话数（观测/测试出口）。
   *
   * @returns 登记数。
   */
  public size(): number {
    return this.sessions.size;
  }

  /**
   * 关闭并清空全部会话（测试/宿主显式回收）。
   *
   * @returns 无返回值。
   */
  public clear(): void {
    for (const session of this.sessions.values()) session.close();
    this.sessions.clear();
  }

  /**
   * 超上限即驱逐最旧会话（关闭后整条回收）。
   *
   * @returns 无返回值。
   */
  private evictIfNeeded(): void {
    while (this.sessions.size > SessionStateStore.MAX_SESSIONS) {
      const oldest = this.sessions.keys().next();
      if (oldest.done === true) return;
      const session = this.sessions.get(oldest.value);
      this.sessions.delete(oldest.value);
      session?.close();
      log.debug('sessionState.evicted', { sessionId: oldest.value });
    }
  }
}
