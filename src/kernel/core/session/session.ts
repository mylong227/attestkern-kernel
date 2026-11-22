/**
 * 会话聚合（session-scoped state + lifecycle）。
 *
 * 2026-11-22 架构收敛：此前 Agent 只持有一个 `SessionScopedState` 袋子，
 * 「会话」没有对象身份，也无法回答「这个 session 跑了几回合、何时回收」。
 * `Session` 把**身份、跨回合状态、回合计数、关闭状态**收进一个所有者；事件日志、
 * 取消令牌、持久化器仍由 `AgentSessionRuntime` 按回合登记（后续可继续并入本类），
 * 但会话级字段不再散落在 Map 的裸值里。
 *
 * 生命周期：`SessionStateStore.sessionOf(id)` 创建/续命；LRU 驱逐或显式 `clear()`
 * 调 `close()`；关闭后 `beginTurn()` fail-closed（防止已回收会话继续写状态）。
 */
import { SessionScopedState } from './sessionScopedState.ts';

/** 会话快照（观测/测试出口；不含可变引用）。 */
export interface SessionSnapshot {
  readonly id: string;
  readonly turns: number;
  readonly createdAt: number;
  readonly lastUsedAt: number;
  readonly closed: boolean;
}

/** 会话聚合：身份 + 跨回合状态 + 生命周期计数。 */
export class Session {
  /** 会话 id（与事件日志/存档同一 id）。 */
  public readonly id: string;
  /** 跨回合状态（前缀计量 / 工具稳定集）。 */
  public readonly state: SessionScopedState;
  /** 创建时刻（毫秒）。 */
  public readonly createdAt: number;
  /** 最近一次使用时刻（毫秒；`touch`/`beginTurn` 更新）。 */
  private lastUsedAtValue: number;
  /** 已开始的回合数（`beginTurn` 自增）。 */
  private turnsValue = 0;
  /** 是否已关闭（关闭后不得再开回合）。 */
  private closedValue = false;

  /**
   * @param id 会话 id。
   * @param now 创建时刻（测试可注入；缺省当前时间）。
   */
  public constructor(id: string, now = Date.now()) {
    this.id = id;
    this.state = new SessionScopedState();
    this.createdAt = now;
    this.lastUsedAtValue = now;
  }

  /** 已开始回合数。 */
  public get turns(): number {
    return this.turnsValue;
  }

  /** 最近使用时刻。 */
  public get lastUsedAt(): number {
    return this.lastUsedAtValue;
  }

  /** 是否已关闭。 */
  public get closed(): boolean {
    return this.closedValue;
  }

  /**
   * 续命（不开始回合）：更新 lastUsedAt。
   * @param now 时刻（缺省当前时间）。
   * @returns 无返回值。
   */
  public touch(now = Date.now()): void {
    this.lastUsedAtValue = now;
  }

  /**
   * 开始一个回合：续命并自增计数；已关闭则 fail-closed。
   * @param now 时刻（缺省当前时间）。
   * @returns 本回合序号（从 1 开始）。
   * @throws Error 会话已关闭。
   */
  public beginTurn(now = Date.now()): number {
    if (this.closedValue) {
      throw new Error(`会话 ${this.id} 已关闭，不能开始新回合`);
    }
    this.touch(now);
    this.turnsValue += 1;
    return this.turnsValue;
  }

  /**
   * 结束当前回合（只续命；幂等）。
   * @param now 时刻（缺省当前时间）。
   * @returns 无返回值。
   */
  public endTurn(now = Date.now()): void {
    this.touch(now);
  }

  /**
   * 关闭会话：释放状态引用并标记 closed（幂等）。
   * @returns 本次是否从「未关闭」变为「关闭」。
   */
  public close(): boolean {
    if (this.closedValue) return false;
    this.closedValue = true;
    return true;
  }

  /**
   * 取不可变快照（观测/测试）。
   * @returns 会话快照。
   */
  public snapshot(): SessionSnapshot {
    return {
      id: this.id,
      turns: this.turnsValue,
      createdAt: this.createdAt,
      lastUsedAt: this.lastUsedAtValue,
      closed: this.closedValue,
    };
  }
}
