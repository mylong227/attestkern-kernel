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
}

/** 订阅回调。 */
export type SessionListener = (event: SessionEvent) => void;

/** Hub 选项。 */
export interface WorkbenchHubOptions {
  /** 时钟注入（测试用）；缺省系统时钟。 */
  readonly now?: (() => string) | undefined;
  /** 每会话内存缓冲上限（超出丢最旧；缺省 10_000 条——约等于超长会话的一天量）。 */
  readonly bufferLimit?: number | undefined;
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
  private readonly now: () => string;

  public constructor(options: WorkbenchHubOptions = {}) {
    this.bufferLimit = options.bufferLimit ?? 10_000;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** {@inheritdoc EventPort.emit} */
  public emit(event: SessionEvent): void {
    const sessionId = event.sessionId;
    const info = this.sessions.get(sessionId);
    if (info === undefined) {
      this.sessions.set(sessionId, {
        sessionId,
        eventCount: 1,
        lastSeq: event.seq,
        startedAt: event.timestamp,
      });
    } else {
      info.eventCount += 1;
      if (event.seq !== undefined) info.lastSeq = event.seq;
    }
    const buffer = this.buffers.get(sessionId);
    if (buffer === undefined) {
      this.buffers.set(sessionId, [event]);
    } else {
      buffer.push(event);
      if (buffer.length > this.bufferLimit) buffer.splice(0, buffer.length - this.bufferLimit);
    }
    const set = this.listeners.get(sessionId);
    if (set !== undefined) {
      for (const listener of set) listener(event);
    }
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
    return () => {
      set?.delete(listener);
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
