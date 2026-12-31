import type { StoragePort } from '../../contracts/ports/memory/storage/storagePort.ts';
import type { CheckpointManagerPort } from '../../contracts/ports/runtime/checkpointManager/checkpointManagerPort.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import { RequiredObserverError } from '../../contracts/errors/requiredObserverError.ts';
import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import type { HostLogger } from '../../contracts/ports/host/hostLogger.ts';
import type { AgentSessionOpen } from "./agentSessionRuntime/agentSessionOpen.ts";
import { AppendOnlyEventLog } from './appendOnlyEventLog.ts';
import { LiveSessionRewindRegistryFactory, sharedRewindRegistryFactory } from './liveSessionRewindRegistryFactory.ts';
import type { LiveSessionRewindRegistry } from './liveSessionRewindRegistry.ts';
import { CancellationToken } from './loop/cancellationToken.ts';
import { EventPersister } from './loop/eventPersister.ts';
import type { Session } from './session/session.ts';
import { SessionFork } from './session/sessionFork.ts';
import type { ForkPoint } from '../../contracts/ports/runtime/agent/forkPoint.ts';
import { SessionRecorder } from './sessionRecorder.ts';
import { SessionRunTable, type SessionRunEntry } from './sessionRunTable.ts';
import type { TurnRunner } from './turnRunner.ts';
export type { AgentSessionFinish } from "./agentSessionRuntime/agentSessionFinish.ts";
export type { AgentSessionOpen } from "./agentSessionRuntime/agentSessionOpen.ts";

import type { AgentSessionFinish } from "./agentSessionRuntime/agentSessionFinish.ts";

import type { SessionReservation } from "./agentSessionRuntime/sessionReservation.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * Agent 会话运行时：在跑会话表、取消令牌、write-behind 持久化器、回卷登记的生命周期。
 *
 * 从 `Agent` 按职责缝抽出：`Agent` 只负责「一次任务怎么跑」，本类负责「一次会话占用哪些
 * 进程内资源、何时登记/反登记/收尾」。两者共享同一隔离纪律——回卷与在跑登记都按身份
 * 反注册，先结束的回合不得摘掉后启动回合的资源。
 */
export class AgentSessionRuntime {
  /** 在跑会话登记（按 sessionId 隔离）。 */
  private readonly running = new SessionRunTable();
  /**
   * 已**同步预留**但尚未登记的会话槽位（2026-11-08 审计 P0：并发 resume 的 TOCTOU）。
   *
   * 为什么需要它：旧实现只在 hydrate **之后**（`open()`）才登记在跑会话，而“是否已有回合
   * 在跑”的检查发生在第一个 `await storage.load(...)` **之前**。两个并发 `resume(sameId)`
   * 因此都能通过检查：各自 hydrate 一份历史、各自跑回合，回合同的**全量快照覆盖写**互相
   * 覆盖，最终存档是两份事件的杂交体（模型上下文与磁盘事实源分叉）。
   * 预留是同步完成的（无 await），第二路必然在第一个 await 之前失败；`open()` 把它转成
   * 正式登记，`reserve()` 返回的释放器在回合结束（含异常/构造抛错）时幂等归还。
   *
   * 值为身份令牌 + 取消令牌：释放只在自己仍是持有者时生效，避免先结束的回合清掉后启动
   * 回合的预留（与 `SessionRunTable.deleteIf` 同一条隔离纪律）；取消令牌让加载期可取消。
   */
  private readonly reservations = new Map<string, SessionReservation>();

  /**
   * @param storage 存储端口（write-behind 与兜底落盘）。
   * @param events 事件出口（收尾时 flush 观测缓冲）。
   * @param checkpoints 自动检查点端口（登记/反登记在跑内存事件源）。
   */
  public constructor(
    private readonly storage: StoragePort,
    private readonly events: EventPort,
    private readonly checkpoints: CheckpointManagerPort,
    /** 回卷登记表工厂（构造注入；缺省用进程级共享实例，与既有装配兼容）。 */
    private readonly rewindFactory: LiveSessionRewindRegistryFactory = sharedRewindRegistryFactory,
    private readonly diagnostics?: HostLogger,
    private readonly assertOrganization?: (events: readonly SessionEvent[]) => void,
  ) {}

  /** 本运行时按存储取用的回卷登记表（同一 storage 恒得同一实例）。 */
  private get rewindRegistry(): LiveSessionRewindRegistry {
    return this.rewindFactory.forScope(this.storage, this.diagnostics);
  }

  /**
   * 取消在跑会话。
   * @param reason 取消原因。
   * @param sessionId 目标会话；缺省取消全部在跑会话。
   * @returns 无返回值。
   */
  public cancel(
    reason: 'user' | 'timeout' | 'shutdown' | { readonly custom: string } = 'user',
    sessionId?: string,
  ): void {
    if (sessionId !== undefined) {
      this.running.get(sessionId)?.cancel.cancel(reason);
      // 加载期（已预留、未登记）同样要能取消：否则按 Stop/shutdown 只对「已在跑」的会话生效。
      this.reservations.get(sessionId)?.cancel.cancel(reason);
      return;
    }
    for (const session of this.running.all()) {
      session.cancel.cancel(reason);
    }
    for (const reservation of this.reservations.values()) {
      reservation.cancel.cancel(reason);
    }
  }

  /**
   * 在跑会话 id（插入序）。
   * @returns 会话 id 数组。
   */
  public ids(): string[] {
    return this.running.ids();
  }

  /**
   * 会话是否在跑（含**已预留但尚未登记**的槽位）。
   * @param sessionId 会话 id。
   * @returns 已登记或已预留为 true。
   */
  public has(sessionId: string): boolean {
    return this.running.has(sessionId) || this.reservations.has(sessionId);
  }

  /**
   * **同步预留**会话槽位（2026-11-08 审计 P0）：必须在任何 `await` 之前调用。
   *
   * 语义：占用即成功，返回幂等释放器；已被占用（在跑或已预留）则抛错——错误类型与文案
   * 与旧实现的并发防御完全一致（调用方契约不变）。
   * 释放器用**身份令牌**判定：只在本次预留仍是当前持有时删除，先结束的回合不会误清
   * 后启动回合的预留。
   * @param sessionId 会话 id。
   * @param signal 仅绑定本次预留，进入运行阶段后仍然有效。
   * @returns 幂等释放器（回合结束/异常出口都必须调用）。
   * @throws Error 该会话已有回合在跑（或已预留）时。
   */
  public reserve(sessionId: string, signal?: AbortSignal): () => void {
    if (this.has(sessionId)) {
      throw new AttestError(ErrorCode.SESSION_BUSY, `会话 ${String(sessionId)} 已有回合在跑：不允许并发执行（事件历史会互相覆盖）`);
    }
    if (signal !== undefined && !(signal instanceof AbortSignal)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'signal 必须是 AbortSignal');
    }
    const reservation: SessionReservation = { token: {}, cancel: new CancellationToken() };
    // open 会接管同一令牌。绑定令牌而非按 id 查找，旧信号不能取消后来的回合。
    const onAbort = (): void => reservation.cancel.cancel('user');
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    this.reservations.set(sessionId, reservation);
    return (): void => {
      signal?.removeEventListener('abort', onAbort);
      if (this.reservations.get(sessionId) === reservation) {
        this.reservations.delete(sessionId);
      }
    };
  }

  /**
   * 已预留未登记的会话 id（review-r20 P2-4：reserve→open 之间含 hydrate await——close 的
   * drain 只看 running 表会漏掉这段窗口，双表轮询才能等到「回合真正收尾或退出」）。
   * @returns 预留中的会话 id 数组。
   */
  public reservedIds(): string[] {
    return [...this.reservations.keys()];
  }

  public checkReservation(sessionId: string): void {
    this.reservations.get(sessionId)?.cancel.throwIfAborted();
  }

  /** 先同步占位，让 close 和 cancel 看见等锁及读历史的回合。 */
  public async withExecution<T>(id: string, run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = this.reserve(id, signal);
    try {
      this.checkReservation(id);
      return await this.rewindRegistry.exclusive(this.storage, id, () => {
        this.checkReservation(id);
        return run();
      }, () => this.cancel({ custom: '会话租约失效' }, id));
    } finally { release(); }
  }

  /**
   * 读会话事件（纯读、零副作用）：在跑会话读内存事实源，否则读存档。
   * @param sessionId 会话 id。
   * @returns 事件数组；不存在的会话为空数组。
   */
  public async eventsOf(sessionId: string): Promise<readonly SessionEvent[]> {
    return (await this.readView(sessionId)).events;
  }

  /** 在投影、续跑或查找锚点前，先验明同一份历史的会话和组织归属。 */
  private checkedHistory(sessionId: string, events: readonly SessionEvent[]): readonly SessionEvent[] {
    if (events.some(event => event.sessionId !== sessionId)) throw new AttestError(ErrorCode.STORAGE_CORRUPT, '会话归属不符');
    this.assertOrganization?.(events);
    return events;
  }

  /** 只读查询可以显示未完成恢复，但必须让宿主看到状态。 */
  public async readView(sessionId: string, readEffects?: () => readonly { readonly callId: string; readonly tool: string }[]) {
    // 同步取得活动调用、效果日志和事件截面。读存档期间若会话已启动，优先采用内存。
    const capture = (history: readonly SessionEvent[], recovery: 'none' | 'completed' | 'deferred') => {
      const live = this.running.get(sessionId);
      const events = this.checkedHistory(sessionId, live ? [...live.events()] : history);
      const effects = readEffects ? [...(live?.toolActivity?.snapshot() ?? []), ...readEffects()] : [];
      return { events, active: this.has(sessionId), recovery, effects };
    };
    if (this.running.get(sessionId)) return capture([], 'none');
    let recovery: 'none' | 'completed' | 'deferred' = 'none';
    // 2026-12-12 CR P2-1：读路径**确有**受控副作用——仅当存在未完成的回滚日志时完成恢复
    // （restore 工作区文件 + 写回存档，幂等）。目的正是「读出一致历史」，故在 `Agent.eventsOf`
    // 的契约里如实声明；恢复失败（如另一进程仍持锁）降级为告警并返回盘上事实，
    // 不让一次只读查询因并发恢复而失败。
    try {
      const pending = this.checkpoints.pendingRecovery?.(sessionId);
      await this.checkpoints.recover?.(sessionId);
      if (pending) recovery = 'completed';
    } catch (error) {
      if (error instanceof AttestError && error.code === ErrorCode.PERMISSION_DENIED) throw error;
      recovery = 'deferred';
      this.diagnostics?.warn('session.recover.deferred', { sessionId, error: ErrorMessage.of(error) });
    }
    return capture(await this.storage.load(sessionId), recovery);
  }

  /** 执行入口不得在中断的事务上追加新事件。 */
  public async loadHistory(sessionId: string): Promise<readonly SessionEvent[]> {
    await this.checkpoints.recover?.(sessionId);
    if (this.checkpoints.pendingRecovery?.(sessionId)) throw new AttestError(ErrorCode.CONFLICT, '会话恢复尚未完成');
    return this.checkedHistory(sessionId, await this.storage.load(sessionId));
  }

  /** 在源存档锁内只读已提交前缀。未完成的回滚须显式处理，不能借分叉恢复文件。 */
  private async withSource<T>(id: string, read: (history: SessionFork) => Promise<T>): Promise<T> {
    if (!this.storage.withSessionLock) throw new AttestError(ErrorCode.NOT_CONFIGURED, '历史分叉要求存储提供会话锁');
    return this.storage.withSessionLock(id, async () => {
      if (this.checkpoints.pendingRecovery?.(id)) throw new AttestError(ErrorCode.CONFLICT, '源会话正在恢复');
      const history = new SessionFork(id, this.checkedHistory(id, await this.storage.load(id)));
      if (this.checkpoints.pendingRecovery?.(id)) throw new AttestError(ErrorCode.CONFLICT, '源会话正在恢复');
      return read(history);
    });
  }

  public forkPoints(id: string): Promise<readonly ForkPoint[]> {
    return this.withSource(id, async history => history.points());
  }

  /** 存档一次原子创建，不打开运行回合，不复制父级可变状态。 */
  public async forkAt(id: string, point: ForkPoint, target: Parameters<SessionFork['branch']>[1] & { revision?: string }) {
    return this.withExecution(target.sessionId, () => this.withSource(id, async history => {
      if (!this.storage.atomicAppend || !this.storage.append) {
        throw new AttestError(ErrorCode.NOT_CONFIGURED, '历史分叉要求原子追加能力');
      }
      const { events, result } = history.branch(point, target, target.revision);
      this.checkReservation(target.sessionId);
      await this.storage.append(target.sessionId, events, 0);
      return result;
    }));
  }

  /**
   * 登记一次在跑会话的资源。
   * @param sessionId 会话 id。
   * @param recorder 会话记录器。
   * @param eventLog 内存事件日志。
   * @returns 登记项与 `TurnRunner` 绑定器。
   */
  public open(
    sessionId: string,
    recorder: SessionRecorder,
    eventLog: AppendOnlyEventLog,
    session?: Session,
    persistedEventCount = 0,
  ): AgentSessionOpen {
    // 预留 → 正式登记：两者之间没有 await，故不会出现「既不在预留表也不在跑表」的窗口。
    // 收养预留的取消令牌：加载期已按下的取消必须延续到回合里（不是换一个新令牌重新开始）。
    const reservation = this.reservations.get(sessionId);
    this.reservations.delete(sessionId);
    // 事务式登记（2026-11-10 审计）：下面两步都会调用**注入端口/存储实例注册表**，任何一步抛错
    // 都必须把已登记的资源回滚，否则本会话会永久处于「在跑」状态且闭包钉住事件数组。
    let liveRegistered = false;
    let rewinder: ((size: number) => Promise<void>) | undefined;
    try {
      // P1-20：检查点快照取内存事实源（write-behind 窗口内磁盘会落后）。
      this.checkpoints.registerLiveEvents?.(sessionId, () => eventLog.all(), () => recorder.verificationTurnId);
      liveRegistered = true;
      const live: { runner?: TurnRunner } = {};
      const persister = new EventPersister(this.storage, sessionId, () => eventLog.all(), {
        persistedEventCount,
      }, this.diagnostics);
      rewinder = this.registerRewinder(sessionId, recorder, persister, () => live.runner);
      const entry: SessionRunEntry = {
        cancel: reservation?.cancel ?? new CancellationToken(),
        persister,
        // 检查点回滚的内存侧通路：没有它，rollback 只改磁盘，运行中会话的下一步
        // write-behind 会把回滚原样覆盖回去。
        rewinder,
        // 只读消费者的实时事件源（与持久化器共用 eventLog，但不动盘、不广播）。
        events: (): readonly SessionEvent[] => eventLog.all(),
        toolActivity: recorder.toolActivity,
        ...(session === undefined ? {} : { session }),
      };
      session?.attachTurn(entry);
      this.running.set(sessionId, entry);
      return {
        entry,
        bindRunner: (runner: TurnRunner): void => {
          live.runner = runner;
        },
      };
    } catch (error) {
      if (rewinder !== undefined) {
        this.rewindRegistry.unregister(sessionId, rewinder);
      }
      if (liveRegistered) {
        this.checkpoints.unregisterLiveEvents?.(sessionId);
      }
      throw error;
    }
  }

  /**
   * 回合收尾：flush write-behind → 按需全量落盘 → 观测出口 flush → **最后**反登记（fail-closed）：
   * 反登记用 `deleteIf`/身份一致删除，身份不一致的并发登记不得被先结束的回合清掉。
   *
   * @param sessionId 会话 id。
   * @param entry 本回合登记项。
   * @param eventLog 事件日志。
   * @param persister 本回合持久化器。
   * @returns 收尾时事件数 + 落盘失败原因。
   */
  public async finish(
    sessionId: string,
    entry: SessionRunEntry,
    eventLog: AppendOnlyEventLog,
    persister: EventPersister,
  ): Promise<AgentSessionFinish> {
    entry.session?.detachTurn(entry);
    this.checkpoints.unregisterLiveEvents?.(sessionId);
    this.rewindRegistry.unregister(sessionId, entry.rewinder);
    try {
      // 先 flush 在飞写，再决定是否需要全量 persist——顺序反了会让更早排队的旧快照覆盖新历史。
      await persister.flush();
      const needsFullSave = persister.hasUnsaved(eventLog.all());
      persister.dispose();
      let persistedAt = eventLog.size();
      let error: string | undefined;
      if (needsFullSave) {
        if (persister.requiresAtomicAppend) {
          persistedAt = persister.savedCount;
          error = persister.failureReason() ?? '会话历史未能安全落盘';
        } else {
          error = await this.save(sessionId, eventLog.all());
        }
      } else {
        await this.writeSummary(sessionId, eventLog.all());
      }
      // 必需回执失败必须传给调用方，普通遥测（如 OTLP span）冲刷失败只告警。
      try {
        await this.events.flush?.();
      } catch (error) {
        if (error instanceof RequiredObserverError) throw error;
        this.diagnostics?.warn('session.events.flush.failed', {
          sessionId,
          error: ErrorMessage.of(error),
        });
      }
      return { persistedAt, error };
    } finally {
      // 单飞锁必须持有到**落盘完成**：旧实现先反登记再 flush/save，收尾数秒内并发 resume
      // 能通过守卫并各自全量覆盖（事件历史分叉）。
      this.running.deleteIf(sessionId, entry);
    }
  }

  /**
   * 登记内存事件流回卷回调。
   * @param sessionId 会话 ID。
   * @param recorder 会话记录器。
   * @param persister 增量持久化器。
   * @param runnerOf 惰性取当前回合的 TurnRunner（回卷后重新对齐压缩游标）。
   * @returns 登记进去的回卷回调（供结束时的身份一致反注册）。
   */
  private registerRewinder(
    sessionId: string,
    recorder: SessionRecorder,
    persister: EventPersister,
    runnerOf: () => TurnRunner | undefined,
  ): (size: number) => Promise<void> {
    const rewinder = async (size: number): Promise<void> => {
      recorder.rewindTo(size);
      // 内存事件流 / 检索索引 / 磁盘三层之外，压缩游标也必须跟着回卷——否则它会继续
      // 引用已被截断的折叠点（症状：同进程内不对、重启后对了）。
      runnerOf()?.rewindCompactionState();
      await persister.rewindTo(size);
      try {
        this.events.historyChanged?.(sessionId);
      } catch (error) {
        if (error instanceof RequiredObserverError) throw error;
        this.diagnostics?.warn('session.history.notification_failed', { sessionId });
      }
    };
    this.rewindRegistry.register(sessionId, rewinder);
    return rewinder;
  }

  /**
   * 追加通道已落盘时补写旁路摘要（应用侧会话列表读它免整档解析）；失败只告警。
   * @param sessionId 会话 id。
   * @param events 完整事件快照。
   * @returns 无返回值。
   */
  private async writeSummary(
    sessionId: string,
    events: readonly SessionEvent[],
  ): Promise<void> {
    const writeSummary = this.storage.writeSummary;
    if (writeSummary === undefined) {
      return;
    }
    try {
      await writeSummary.call(this.storage, sessionId, events);
    } catch (error) {
      this.diagnostics?.warn('session.summary.failed', { sessionId, error: ErrorMessage.of(error) });
    }
  }

  /**
   * 全量落盘（fail-soft）：持久化失败只告警，不向上抛，绝不用存储错误掩盖原始异常。
   * @param sessionId 会话 id。
   * @param events 完整事件快照。
   * @returns 失败原因；成功为 undefined。
   */
  public async save(
    sessionId: string,
    events: readonly SessionEvent[],
    expectedCount?: number,
  ): Promise<string | undefined> {
    try {
      if (expectedCount !== undefined && this.storage.atomicAppend === true && this.storage.append !== undefined) {
        await this.storage.append(sessionId, events, expectedCount);
      } else {
        await this.storage.save(sessionId, events);
      }
      return undefined;
    } catch (error) {
      const message = ErrorMessage.of(error);
      this.diagnostics?.warn('session.persist.failed', { sessionId, error: message });
      return message;
    }
  }
}
