import type { HostLogger } from '../../../contracts/ports/host/hostLogger.ts';
import type { Session } from './session.ts';
import { Session as SessionAggregate } from './session.ts';
import type { SessionScopedState } from './sessionScopedState.ts';

/**
 * 会话存储（Agent 实例持有；无静态可变状态）：Map 存 `Session` 聚合。
 * LRU 上界 = 最近活跃的 N 个会话；驱逐只回收非在跑会话的状态（不改变正确性）。
 */
export class SessionStateStore {
  /** 单个 Agent 实例内的会话状态上限。 */
  public static readonly MAX_SESSIONS = 64;

  /** sessionId → 会话聚合（Map 插入序即 LRU 口径）。 */
  private readonly sessions = new Map<string, Session>();

  /**
   * @param maxSessions 会话状态上限（默认 64；装配方可按部署调整，最小 1）。
   */
  public constructor(
    private readonly maxSessions: number = SessionStateStore.MAX_SESSIONS,
    private readonly isPinned?: (sessionId: string) => boolean,
    private readonly diagnostics?: Pick<HostLogger, 'debug'>,
  ) {
    this.maxSessions = Number.isFinite(maxSessions) ? Math.max(1, Math.floor(maxSessions)) : SessionStateStore.MAX_SESSIONS;
  }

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
   * 超上限即驱逐最旧**非在跑**会话（关闭后整条回收）。
   * 在跑会话不参与驱逐：摘掉它会把跨回合状态（前缀计量/工具稳定集）静默重置。
   * @returns 无返回值。
   */
  private evictIfNeeded(): void {
    while (this.sessions.size > this.maxSessions) {
      let victim: string | undefined;
      for (const [sessionId, session] of this.sessions) {
        // 在跑 或 已预留（reserve→open 窗口）的会话不得驱逐：丢了状态会让后续回合读到
        // 重建的空聚合，与「已登记在跑」的保护必须同口径。
        if (!session.snapshot().running && this.isPinned?.(sessionId) !== true) {
          victim = sessionId;
          break;
        }
      }
      // 结构不可达（限界内）：会话数上限 64，同一时刻不可能全部在跑而仍超限；
      // 该兜底仅为防御未来并发模型变化。
      /* v8 ignore next 1 */
      if (victim === undefined) return;
      const session = this.sessions.get(victim);
      this.sessions.delete(victim);
      session?.close();
      this.diagnostics?.debug('sessionState.evicted', { sessionId: victim });
    }
  }
}
