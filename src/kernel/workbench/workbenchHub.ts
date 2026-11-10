/**
 * 工作台事件枢纽（M6.4 通电，m6-workbench-bridge）。
 *
 * 一份实现同时扮演两个内核端口，让任意 UI 只做「呈现」：
 *  - **EventPort**：会话事件扇出（多订阅者、按会话分topic、会话注册表）+ 全量内存缓冲
 *    （state 投影与 SSE 直播的数据源——SessionRecorder 的每次落盘都伴随广播，
 *    故缓冲 ≡ 完整会话事件流）；
 *  - **UserResponder**：提问桥——模型 `ask_user` 时把问题挂为 pending，
 *    UI 经 HTTP POST 回答即 resolve（`WorkbenchServer` 的 answers 端点）。
 *
 * 用法（宿主进程）：
 * ```ts
 * const wb = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
 * ConfigFactory.build({ events: wb.hub, userResponder: wb.hub, storage, ... });
 * ```
 *
 * 语义边界（如实）：同会话同时只保留**一个** pending 提问（模型侧串行等待；
 * 新提问到达时旧 pending 以空回答放行并告警——绝不静默吞掉）；回答来自 HTTP
 * 调用方（它就是用户的 UI），鉴权由 server 层负责。
 */
import type { AskAnswer } from '../../contracts/ports/runtime/userResponder/askAnswer.ts';
import type { AskContext } from '../../contracts/ports/runtime/userResponder/askContext.ts';
import type { AskQuestion } from '../../contracts/ports/runtime/userResponder/askQuestion.ts';
import type { UserResponder } from '../../contracts/ports/runtime/userResponder.ts';
import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import { CancelledError } from '../core/loop/cancelledError.ts';
import { log } from '../util/logger.ts';

/** 挂起中的提问（UI 呈现「等待用户输入」状态的依据）。 */
export interface PendingAsk {
  readonly sessionId: string;
  readonly questions: readonly AskQuestion[];
  readonly askedAt: string;
}

/** 会话注册表条目（`GET /api/sessions` 的数据源）。 */
export interface SessionInfo {
  readonly sessionId: string;
  /** 可变记账（emit 累计）。 */
  eventCount: number;
  /** 可变记账（高水位 seq；旧存档无 seq 时为 undefined）。 */
  lastSeq?: number | undefined;
  readonly startedAt: string;
  /** 最近一次活动时刻（epoch ms；缓冲淘汰的 LRU 判据）。 */
  lastActivityAt: number;
}

/** 订阅回调。 */
export type SessionListener = (event: SessionEvent) => void;

/** Hub 选项。 */
export interface WorkbenchHubOptions {
  /** 时钟注入（测试用）；缺省系统时钟。 */
  readonly now?: (() => string) | undefined;
  /** 毫秒时钟注入（LRU 判据，测试用）；缺省 `Date.now`。 */
  readonly nowMs?: (() => number) | undefined;
  /** 每会话内存缓冲上限（超出丢最旧；缺省 10_000 条——约等于超长会话的一天量）。 */
  readonly bufferLimit?: number | undefined;
  /**
   * 全部会话内存缓冲的**总事件条数**上限（缺省 20_000）。
   *
   * 为什么需要（2026-11-10 内存审计）：旧实现只有逐会话上限，会话数本身无上限 ⇒
   * 长驻工作台服务里每个开过的会话都会永久保留最多 `bufferLimit` 条事件，
   * 内存随「历史会话数 × 单会话上限」增长（工具结果正文尤其大）。
   * 现在是**全局硬上限**：超限按最近活动时间淘汰整段缓冲（有订阅者/有挂起提问的会话除外），
   * 若全部会话都活跃则从当前会话缓冲头部丢最旧事件。被淘汰的会话仍留在注册表（`eventCount`
   * 保留），`GET /state` 与 SSE 回放自动回落到 storage 历史。
   */
  readonly maxBufferedEvents?: number | undefined;
  /**
   * 会话注册表上限（缺省 256；2026-11-10 内存审计）。
   *
   * `buffers` 已有全局预算，但 `sessions` 注册表本身只增不减 ⇒ 长驻服务按历史会话数
   * 无界增长。超限淘汰最旧且**空闲**（无缓冲订阅者、无挂起提问）的会话条目（连同其缓冲）；
   * 被淘汰的历史会话仍可经宿主 `discoverSessions` 钩子出现在列表里。
   */
  readonly maxSessions?: number | undefined;
}

interface PendingInternal {
  readonly questions: readonly AskQuestion[];
  readonly askedAt: string;
  resolve: (answers: readonly AskAnswer[]) => void;
  reject: (error: Error) => void;
}

export class WorkbenchHub implements EventPort, UserResponder {
  public readonly name = 'workbench-hub';

  private readonly listeners = new Map<string, Set<SessionListener>>();
  private readonly buffers = new Map<string, SessionEvent[]>();
  private readonly sessions = new Map<string, SessionInfo>();
  private readonly pendingBySession = new Map<string, PendingInternal>();
  private readonly bufferLimit: number;
  private readonly maxBufferedEvents: number;
  private readonly maxSessions: number;
  private readonly now: () => string;
  private readonly nowMs: () => number;
  /** 当前全部会话缓冲的事件总数（全局硬上限的记账，恒 ≤ `maxBufferedEvents`）。 */
  private bufferedEvents = 0;

  public constructor(options: WorkbenchHubOptions = {}) {
    this.bufferLimit = Math.max(1, Math.floor(options.bufferLimit ?? 10_000));
    this.maxBufferedEvents = Math.max(1, Math.floor(options.maxBufferedEvents ?? 20_000));
    this.maxSessions = Math.max(1, Math.floor(options.maxSessions ?? 256));
    this.now = options.now ?? (() => new Date().toISOString());
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  /** {@inheritdoc EventPort.emit} */
  public emit(event: SessionEvent): void {
    const sessionId = event.sessionId;
    const info = this.sessions.get(sessionId);
    if (info === undefined) {
      this.evictIdleSessionIfNeeded(sessionId);
      this.sessions.set(sessionId, {
        sessionId,
        eventCount: 1,
        lastSeq: event.seq,
        startedAt: event.timestamp,
        lastActivityAt: this.nowMs(),
      });
    } else {
      info.eventCount += 1;
      info.lastActivityAt = this.nowMs();
      if (event.seq !== undefined) info.lastSeq = event.seq;
    }
    const buffer = this.buffers.get(sessionId);
    if (buffer === undefined) {
      if (this.reserveBufferSlot(sessionId)) {
        this.buffers.set(sessionId, [event]);
        this.bufferedEvents += 1;
      }
      // 全局预算已满且没有可淘汰的空闲会话：**不缓冲**这一条（事件仍广播给订阅者，
      // `/state` 与 SSE 回放回落 storage），避免「新会话把内存顶穿」。
    } else {
      buffer.push(event);
      this.bufferedEvents += 1;
      const overflow = buffer.length - this.bufferLimit;
      if (overflow > 0) {
        buffer.splice(0, overflow);
        this.bufferedEvents -= overflow;
      }
      this.trimToGlobalBudget(sessionId);
    }
    const set = this.listeners.get(sessionId);
    if (set !== undefined) {
      for (const listener of set) listener(event);
    }
  }

  /**
   * 为**新会话缓冲**腾出全局预算（必要时按 LRU 淘汰整段缓冲）。
   * @param sessionId 即将写入的会话 id（不得淘汰自己）。
   * @returns 有容量时 true；所有候选都活跃且预算已满时 false。
   */
  private reserveBufferSlot(sessionId: string): boolean {
    while (this.bufferedEvents >= this.maxBufferedEvents) {
      if (!this.evictIdleBuffer(sessionId)) return false;
    }
    return true;
  }

  /**
   * 全局预算超限时收缩：先淘汰空闲会话的整段缓冲，无空闲会话则丢当前会话的最旧事件。
   * @param sessionId 当前写入的会话 id。
   * @returns 无返回值。
   */
  private trimToGlobalBudget(sessionId: string): void {
    while (this.bufferedEvents > this.maxBufferedEvents) {
      if (this.evictIdleBuffer(sessionId)) continue;
      const current = this.buffers.get(sessionId);
      if (current === undefined || current.length === 0) return;
      current.shift();
      this.bufferedEvents -= 1;
    }
  }

  /**
   * 淘汰一段**空闲**会话的缓冲（无订阅者、无挂起提问，按最近活动时间最旧优先）。
   * @param exceptSessionId 不得淘汰的会话（当前写入者）。
   * @returns 确有缓冲被淘汰时为 true。
   */
  private evictIdleBuffer(exceptSessionId: string): boolean {
    let victim: SessionInfo | undefined;
    for (const info of this.sessions.values()) {
      if (info.sessionId === exceptSessionId) continue;
      if (!this.buffers.has(info.sessionId)) continue;
      if ((this.listeners.get(info.sessionId)?.size ?? 0) > 0) continue;
      if (this.pendingBySession.has(info.sessionId)) continue;
      if (victim === undefined || info.lastActivityAt < victim.lastActivityAt) {
        victim = info;
      }
    }
    if (victim === undefined) return false;
    const dropped = this.buffers.get(victim.sessionId);
    this.buffers.delete(victim.sessionId);
    this.bufferedEvents -= dropped?.length ?? 0;
    return true;
  }

  /**
   * 会话注册表超限时淘汰最旧的**空闲**会话（连同其缓冲）。
   * @param exceptSessionId 不得淘汰的会话（当前写入者）。
   * @returns 无返回值。
   */
  private evictIdleSessionIfNeeded(exceptSessionId: string): void {
    while (this.sessions.size >= this.maxSessions) {
      let victim: SessionInfo | undefined;
      for (const info of this.sessions.values()) {
        if (info.sessionId === exceptSessionId) continue;
        if ((this.listeners.get(info.sessionId)?.size ?? 0) > 0) continue;
        if (this.pendingBySession.has(info.sessionId)) continue;
        if (victim === undefined || info.lastActivityAt < victim.lastActivityAt) {
          victim = info;
        }
      }
      if (victim === undefined) return; // 全部活跃：宁可暂时超限，也不丢活跃会话
      this.listeners.delete(victim.sessionId);
      const dropped = this.buffers.get(victim.sessionId);
      this.buffers.delete(victim.sessionId);
      this.bufferedEvents -= dropped?.length ?? 0;
      this.sessions.delete(victim.sessionId);
    }
  }

  /**
   * 当前全部会话缓冲的事件总条数（观测/判据用）。
   * @returns 事件条数。
   */
  public bufferedEventCount(): number {
    return this.bufferedEvents;
  }

  /**
   * 订阅某会话的实时事件（SSE 直播用）。
   * @param sessionId 会话 id。
   * @param listener 回调。
   * @returns 退订函数（幂等）。
   */
  public subscribe(sessionId: string, listener: SessionListener): () => void {
    let set = this.listeners.get(sessionId);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(sessionId, set);
    }
    set.add(listener);
    const info = this.sessions.get(sessionId);
    if (info !== undefined) info.lastActivityAt = this.nowMs();
    return () => {
      set?.delete(listener);
      // 空订阅表也要删键：否则「订阅过的会话」会永久占一个 Map 条目（2026-11-10 内存审计）。
      if (set !== undefined && set.size === 0) this.listeners.delete(sessionId);
    };
  }

  /** 会话的内存事件缓冲（state 投影与无 Last-Event-ID 回放的数据源；可能不含进程启动前的历史）。 */
  public eventsOf(sessionId: string): readonly SessionEvent[] {
    return this.buffers.get(sessionId) ?? [];
  }

  /** 已见会话注册表（按首见顺序）。 */
  public sessionInfos(): readonly SessionInfo[] {
    return [...this.sessions.values()];
  }

  /** {@inheritdoc UserResponder.ask} */
  public async ask(questions: readonly AskQuestion[], context?: AskContext): Promise<readonly AskAnswer[]> {
    const sessionId = context?.sessionId ?? '';
    const info = this.sessions.get(sessionId);
    if (info !== undefined) info.lastActivityAt = this.nowMs();
    const previous = this.pendingBySession.get(sessionId);
    if (previous !== undefined) {
      // 同会话新提问覆盖旧 pending：旧的以空回答放行（模型侧串行等待下不应发生；发生了也如实放行）。
      log.warn('workbench.ask.superseded', { sessionId });
      previous.resolve([]);
    }
    return new Promise<readonly AskAnswer[]>((resolve, reject) => {
      this.pendingBySession.set(sessionId, {
        questions,
        askedAt: this.now(),
        resolve: (answers) => {
          this.pendingBySession.delete(sessionId);
          resolve(answers);
        },
        reject: (error) => {
          this.pendingBySession.delete(sessionId);
          reject(error);
        },
      });
    });
  }

  /**
   * 取消某会话的挂起提问（用户停止回合时由 `ask_user` 工具/宿主调用）。
   *
   * 为什么需要：取消令牌只让 `ask()` 的等待方不再等待，挂起项仍留在 `pendingBySession`，
   * UI 会一直显示「等待输入」，且下一次同会话提问会触发「旧 pending 被覆盖」。
   * @param sessionId 会话 id。
   * @returns 确有挂起提问被取消时为 true。
   */
  public cancelPending(sessionId: string): boolean {
    const pending = this.pendingBySession.get(sessionId);
    if (pending === undefined) return false;
    pending.reject(new CancelledError('user'));
    return true;
  }

  /**
   * 回答挂起中的提问（HTTP answers 端点的落点）。
   * @param sessionId 会话 id。
   * @param answers 与问题 id 对应的回答数组。
   * @returns 是否有挂起提问被本次回答解决（false = 无 pending，调用方应回 409）。
   */
  public answer(sessionId: string, answers: readonly AskAnswer[]): boolean {
    const pending = this.pendingBySession.get(sessionId);
    if (pending === undefined) return false;
    pending.resolve(answers);
    return true;
  }

  /** 会话当前挂起提问（UI「等待输入」状态；无则 undefined）。 */
  public pendingAsk(sessionId: string): PendingAsk | undefined {
    const pending = this.pendingBySession.get(sessionId);
    return pending === undefined
      ? undefined
      : { sessionId, questions: pending.questions, askedAt: pending.askedAt };
  }
}
