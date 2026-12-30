import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { CronSchedulePort } from '../../contracts/ports/schedule/cronSchedulePort.ts';
import type { Routine } from '../../contracts/ports/schedule/routine.ts';
import type { RoutineSchedule } from '../../contracts/ports/schedule/routineSchedule.ts';
import type { RoutineRetryOptions } from '../../contracts/ports/schedule/routineRetryOptions.ts';
import type { RoutineSchedulerOptions } from '../../contracts/ports/schedule/routineSchedulerOptions.ts';
import { AttestHome } from '../util/api/home.ts';
import { builtinDefaults } from '../util/api/defaults.ts';
import { AsyncFileLock, FileLock } from '../util/api/locks.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { log } from '../util/api/logging.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { CronExpression } from './cronExpression.ts';
import { RoutineStore } from './routineStore.ts';
import { RoutineClaim } from './routineScheduler/routineClaim.ts';
import { RoutineDispatch } from './routineScheduler/routineDispatch.ts';
import type { RoutineRunResult } from './routineScheduler/routineRunResult.ts';
import type { RoutineStoreData } from './routineStore/routineStoreData.ts';

/** 持久化 routine 调度器：租约认领、有界并发、续租与异步 I/O。 */
export class RoutineScheduler {
  private static readonly LIMIT_SHAPE = Shape.objectOf({
    value: Shape.isInteger, min: Shape.isInteger, max: Shape.isInteger,
  });
  private static readonly CONFIG_SHAPE = Shape.objectOf({
    concurrency: RoutineScheduler.LIMIT_SHAPE, leaseMs: RoutineScheduler.LIMIT_SHAPE,
    retry: Shape.objectOf({
      baseDelayMs: RoutineScheduler.LIMIT_SHAPE,
      maxDelayMs: RoutineScheduler.LIMIT_SHAPE,
      maxAttempts: RoutineScheduler.LIMIT_SHAPE,
    }),
  });
  private readonly storePath: string;
  private readonly store: RoutineStore;
  private readonly cron: CronSchedulePort | undefined;
  private readonly timezone: string | undefined;
  private readonly concurrency: number;
  private readonly leaseMs: number;
  private readonly retry: RoutineRetryOptions;
  private timer: ReturnType<typeof setInterval> | null = null;
  private activeTick: RoutineDispatch | undefined;

  /**
   * @param storePath routines.json 路径。
   * @param options cron、时区、并发与租约配置。
   */
  public constructor(
    storePath: string = join(AttestHome.dir(), 'routines.json'),
    options: RoutineSchedulerOptions = {},
  ) {
    const raw = builtinDefaults.json('routine-scheduler');
    if (!RoutineScheduler.CONFIG_SHAPE(raw)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'defaults/routine-scheduler.json 结构非法');
    }
    this.storePath = storePath;
    this.cron = options.cron;
    this.timezone = options.timezone;
    this.store = new RoutineStore(storePath, (schedule) => this.isScheduleValid(schedule));
    this.concurrency = RoutineScheduler.limitOf(options.concurrency, raw.concurrency, 'concurrency');
    this.leaseMs = RoutineScheduler.limitOf(options.leaseMs, raw.leaseMs, 'leaseMs');
    this.retry = {
      baseDelayMs: RoutineScheduler.limitOf(
        options.retry?.baseDelayMs,
        raw.retry.baseDelayMs,
        'retry.baseDelayMs',
      ),
      maxDelayMs: RoutineScheduler.limitOf(
        options.retry?.maxDelayMs,
        raw.retry.maxDelayMs,
        'retry.maxDelayMs',
      ),
      maxAttempts: RoutineScheduler.limitOf(
        options.retry?.maxAttempts,
        raw.retry.maxAttempts,
        'retry.maxAttempts',
      ),
    };
    if (this.retry.baseDelayMs > this.retry.maxDelayMs) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'retry.baseDelayMs 不得大于 retry.maxDelayMs');
    }
  }

  /** 是否具备可注入 cron 能力。 */
  public timezoneAware(): boolean { return this.cron !== undefined; }

  /** 全部任务快照。 */
  public list(): Routine[] { return [...this.store.load().routines]; }

  /**
   * 新增或覆盖一个 routine；同名跨 scope 拒绝。
   * @param routine 任务定义。
   */
  public add(routine: Routine): void {
    const candidate: unknown = routine;
    if (!RoutineStore.isRoutine(candidate) || !this.isScheduleValid(candidate.schedule)) {
      const name = Shape.isObject(candidate) && Shape.isString(candidate['name'])
        ? candidate['name'] : '<invalid>';
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `Invalid routine: ${name}`);
    }
    this.mutate((store) => {
      const scope = candidate.scope ?? 'daemon';
      const index = store.routines.findIndex(
        (item) => item.name === candidate.name && (item.scope ?? 'daemon') === scope,
      );
      if (store.routines.some((item) => item.name === candidate.name && (item.scope ?? 'daemon') !== scope)) {
        throw new AttestError(ErrorCode.ALREADY_EXISTS, `Routine name exists in another scope: ${candidate.name}`);
      }
      if (index < 0) {
        if (busy(candidate) || candidate.resolution || candidate.occurrenceId || candidate.idempotencyKey
          || candidate.attemptDefinitionId || candidate.leaseUntil !== undefined) {
          throw new AttestError(ErrorCode.CONFLICT, '新定义不能携带其他尝试的运行状态');
        }
        store.routines.push({ ...candidate, definitionId: randomUUID() });
      } else {
        const previous = store.routines[index]!;
        if (RoutineClaim.sameDefinition(previous, candidate)) return false;
        if (previous.reconcileRequired || previous.nextAttemptAt !== undefined) {
          throw new AttestError(ErrorCode.CONFLICT, '待对账或重试中的任务不可覆盖定义');
        }
        // 调用方可能回传 list() 的完整快照。新定义从空状态开始，旧尝试只留下对账所需身份。
        const { name, prompt, modelAdapter, schedule, id, enabled, createdAt } = candidate;
        store.routines[index] = {
          name, prompt, modelAdapter, schedule, id, enabled, createdAt, scope: candidate.scope,
          definitionId: randomUUID(), resolution: previous.resolution,
          ...(busy(previous) && {
            leaseUntil: previous.leaseUntil, occurrenceId: previous.occurrenceId,
            idempotencyKey: previous.idempotencyKey, attemptId: previous.attemptId ?? previous.leaseId,
            attemptDefinitionId: previous.attemptDefinitionId ?? previous.definitionId,
          }),
        };
      }
      return true;
    });
  }

  /**
   * 删除指定 scope 下的任务。
   * @returns 是否实际删除。
   */
  public remove(name: string, scope = 'daemon'): boolean {
    return this.mutate((store) => {
      const index = store.routines.findIndex(item => item.name === name && (item.scope ?? 'daemon') === scope);
      if (index < 0) return false;
      if (busy(store.routines[index]!)) throw new AttestError(ErrorCode.CONFLICT, '未决尝试必须保留记录');
      store.routines.splice(index, 1);
      return true;
    });
  }

  /** 标记任务成功执行时间；不存在时无操作。 */
  public markRun(name: string, at: number, scope = 'daemon'): void {
    if (!Number.isFinite(at) || at < 0) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'lastRun 必须是非负有限时间戳');
    }
    this.mutate((store) => {
      let updated = false;
      store.routines = store.routines.map((item) => {
        if (item.name !== name || (item.scope ?? 'daemon') !== scope) return item;
        if (busy(item)) throw new AttestError(ErrorCode.CONFLICT, '未决尝试不得按名称标记成功');
        if (item.lastRun === at) return item;
        updated = true;
        return successfulRun({ ...item, lastAttempt: at }, at);
      });
      return updated;
    });
  }

  /**
   * 对账一个结果未知的 routine attempt。
   * @param name routine 名称。
   * @param outcome 已核实的成功/失败结论；失败必须带摘要。
   * @param scope 驱动方归属。
   * @returns 找到并完成对账时为 true；不存在为 false。
   */
  public reconcile(
    name: string,
    outcome: { readonly attemptId?: string | undefined; readonly ok: boolean; readonly at?: number | undefined; readonly failure?: string | undefined },
    scope = 'daemon',
  ): boolean {
    const at = outcome.at ?? Date.now();
    if (!Number.isFinite(at) || at < 0) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'reconcile.at 必须是非负有限时间戳');
    }
    const failure = outcome.failure?.trim() ?? '';
    if (!outcome.ok && failure === '') {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '失败对账必须提供 failure 摘要');
    }
    return this.mutate((store) => {
      const routine = store.routines.find(
        (item) => item.name === name && (item.scope ?? 'daemon') === scope,
      );
      if (routine === undefined) return false;
      const previous = routine.resolution;
      if (previous && previous.attemptId === outcome.attemptId) {
        if (previous.ok !== outcome.ok || previous.failure !== failure) {
          throw new AttestError(ErrorCode.CONFLICT, '同一次执行已有不同的对账结论');
        }
        return true;
      }
      if (routine.reconcileRequired === undefined) {
        throw new AttestError(ErrorCode.CONFLICT, `routine ${name} 当前没有待对账 attempt`);
      }
      if (routine.lastAttempt !== undefined && at < routine.lastAttempt) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'reconcile.at 不得早于最后一次认领时间');
      }
      const { attemptId } = outcome;
      if (!attemptId || attemptId !== routine.attemptId) {
        throw new AttestError(ErrorCode.CONFLICT, '对账必须匹配原尝试编号');
      }
      const resolution = { attemptId, at, ok: outcome.ok, failure, definitionId: routine.attemptDefinitionId };
      const settled = { ...routine, lastAttempt: at, resolution };
      const index = store.routines.indexOf(routine);
      if (routine.definitionId !== routine.attemptDefinitionId) {
        store.routines[index] = {
          ...routine, resolution, attemptCount: 0, lastAttempt: undefined, lastFailure: undefined,
          leaseId: undefined, leaseUntil: undefined, occurrenceId: undefined, idempotencyKey: undefined,
          attemptId: undefined, attemptDefinitionId: undefined, reconcileRequired: undefined,
        };
      } else {
        store.routines[index] = outcome.ok ? successfulRun(settled, at) : this.failedRun(settled, at, failure);
      }
      return true;
    });
  }

  /**
   * 返回当前到期且未被租约认领的任务。
   * @param now 判定时间。
   * @param scope 驱动方归属。
   */
  public runDue(now = Date.now(), scope = 'daemon'): Routine[] {
    if (!Number.isFinite(now) || now < 0) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'now 必须是非负有限时间戳');
    }
    return this.store.load().routines.filter((routine) => this.isClaimable(routine, now, scope));
  }

  /**
   * 启动周期检查；同一实例重复调用幂等。
   * @param run 到期回调。
   * @param tickMs 检查间隔。
   * @param scope 驱动方归属。
   */
  public start(
    run: (routine: Routine, signal: AbortSignal) => Promise<void>,
    tickMs = 30_000,
    scope = 'daemon',
  ): void {
    if (!Number.isFinite(tickMs) || tickMs <= 0) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'tickMs 必须是正有限数');
    }
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      void this.tick(run, scope).catch((error: unknown) => {
        log.warn('routine.tick.failed', { error: ErrorMessage.of(error) });
      });
    }, tickMs);
    this.timer.unref?.();
  }

  /** 停止领取并请求取消。等待当前批次完成收口，外部未确认的尝试仍需对账。 */
  public stop(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    return this.activeTick?.stop() ?? Promise.resolve();
  }

  /**
   * 认领并执行一轮到期任务；成功才提交 lastRun，失败保留待重试。
   * @param run 到期回调。
   * @param scope 驱动方归属。
   */
  public async tick(
    run: (routine: Routine, signal: AbortSignal) => Promise<void>,
    scope = 'daemon',
  ): Promise<void> {
    if (this.activeTick) {
      this.activeTick.refresh(scope, run);
      return;
    }
    const dispatch = new RoutineDispatch(
      { scope, run },
      { concurrency: this.concurrency, leaseMs: this.leaseMs },
      {
        scan: () => this.runDueAsync(scope),
        claim: due => this.claimRuns(due, scope),
        load: async () => (await this.store.loadAsync()).routines,
        renew: active => this.renewLeases(active, scope),
        complete: results => this.completeRuns(results, scope),
      },
    );
    this.activeTick = dispatch;
    try {
      await dispatch.start();
    } catch (error) {
      log.warn('routine.tick.failed', { error: ErrorMessage.of(error) });
    } finally {
      this.activeTick = undefined;
    }
  }

  private async runDueAsync(scope: string): Promise<Routine[]> {
    const now = Date.now();
    try {
      await this.recoverOrphanedLeases(now, scope);
    } catch (error) {
      log.warn('routine.tick.reconcile_scan_failed', { error: ErrorMessage.of(error) });
      return [];
    }
    try {
      return (await this.store.loadAsync()).routines.filter((routine) => this.isClaimable(routine, now, scope));
    } catch (error) {
      log.warn('routine.tick.store_failed', { error: ErrorMessage.of(error) });
      return [];
    }
  }

  private async claimRuns(due: readonly Routine[], scope: string): Promise<RoutineClaim[]> {
    const wanted = new Map(due.map(routine => [RoutineStore.identityOf(routine.name, scope), routine]));
    return AsyncFileLock.run(this.storePath, async (guard) => {
      const store = await this.store.loadAsync();
      const claimed: RoutineClaim[] = [];
      const now = Date.now();
      store.routines = store.routines.map((routine) => {
        const key = RoutineStore.identityOf(routine.name, routine.scope ?? 'daemon');
        const prior = wanted.get(key);
        if (!prior || prior.definitionId !== routine.definitionId || !RoutineClaim.sameDefinition(prior, routine)
          || !this.isClaimable(routine, now, scope)) return routine;
        const definitionId = routine.definitionId ?? randomUUID();
        const occurrenceId = routine.occurrenceId ?? randomUUID();
        const attemptId = randomUUID();
        const leased: Routine = {
          ...routine,
          definitionId,
          attemptDefinitionId: definitionId,
          occurrenceId,
          idempotencyKey: routine.idempotencyKey ?? occurrenceId,
          attemptId,
          lastAttempt: now,
          attemptCount: (routine.attemptCount ?? 0) + 1,
          leaseUntil: now + this.leaseMs,
          leaseId: attemptId,
        };
        claimed.push(new RoutineClaim(routine, leased));
        return leased;
      });
      if (claimed.length > 0) await this.store.saveAsync(store, guard);
      return claimed;
    });
  }

  private async renewLeases(claimed: readonly RoutineClaim[], scope: string): Promise<Set<RoutineClaim>> {
    const leases = new Map(claimed.map(claim => [RoutineStore.identityOf(claim.leased.name, scope), claim]));
    return await AsyncFileLock.run(this.storePath, async (guard) => {
      const store = await this.store.loadAsync();
      let changed = false;
      const renewed = new Set<RoutineClaim>();
      const until = Date.now() + this.leaseMs;
      store.routines = store.routines.map((routine) => {
        const claim = leases.get(RoutineStore.identityOf(routine.name, routine.scope ?? 'daemon'));
        if (!claim?.matches(routine)) return routine;
        changed = true;
        if (!routine.leaseUntil || routine.leaseUntil <= Date.now()) return expiredLease(routine);
        renewed.add(claim);
        return { ...routine, leaseUntil: until };
      });
      if (changed) await this.store.saveAsync(store, guard);
      return renewed;
    });
  }

  private async completeRuns(results: readonly RoutineRunResult[], scope: string): Promise<void> {
    const byKey = new Map(results.map(result => [RoutineStore.identityOf(result.claim.leased.name, scope), result]));
    await AsyncFileLock.run(this.storePath, async (guard) => {
      const store = await this.store.loadAsync();
      let changed = false;
      store.routines = store.routines.map((routine) => {
        const result = byKey.get(RoutineStore.identityOf(routine.name, routine.scope ?? 'daemon'));
        if (!result || result.claim.leased.attemptId !== routine.attemptId || routine.reconcileRequired
          || (routine.leaseId !== undefined && routine.leaseId !== result.claim.leased.leaseId)) return routine;
        changed = true;
        if (result.status === 'skipped') return result.claim.release(routine);
        if (!routine.leaseUntil || routine.leaseUntil <= Date.now()) return expiredLease(routine);
        if (!result.claim.matches(routine)) {
          const updated = routine.definitionId === result.claim.leased.definitionId
            ? { ...routine, definitionId: randomUUID() } : routine;
          return expiredLease(updated);
        }
        if (result.status === 'unknown') return expiredLease(routine);
        return result.status === 'succeeded'
          ? successfulRun(routine, result.at) : this.failedRun(routine, result.at, result.failure ?? 'unknown routine failure');
      });
      if (changed) await this.store.saveAsync(store, guard);
    });
  }

  /** 把租约已过期却仍无结果的 attempt 标成待对账，绝不自动重跑。 */
  private async recoverOrphanedLeases(now: number, scope: string): Promise<void> {
    await AsyncFileLock.run(this.storePath, async (guard) => {
      const store = await this.store.loadAsync();
      let changed = false;
      store.routines = store.routines.map((routine) => {
        if ((routine.scope ?? 'daemon') !== scope || routine.terminalFailure !== undefined ||
            routine.reconcileRequired !== undefined ||
            (routine.leaseId === undefined && routine.attemptId === undefined)) {
          return routine;
        }
        if (routine.leaseUntil !== undefined && routine.leaseUntil > now) return routine;
        changed = true;
        return expiredLease(routine);
      });
      if (changed) await this.store.saveAsync(store, guard);
    });
  }

  private isClaimable(routine: Routine, now: number, scope: string): boolean {
    if (routine.enabled === false || (routine.scope ?? 'daemon') !== scope) return false;
    if (routine.terminalFailure !== undefined) return false;
    if (routine.reconcileRequired !== undefined) return false;
    if (routine.leaseId !== undefined || routine.attemptId !== undefined) return false;
    return this.isDue(routine, now);
  }

  private isDue(routine: Routine, now: number): boolean {
    if (routine.nextAttemptAt !== undefined && routine.nextAttemptAt > now) return false;
    if (routine.lastRun !== undefined && now - routine.lastRun < 60_000) return false;
    if (routine.schedule.kind === 'interval') {
      return routine.lastRun === undefined || now - routine.lastRun >= routine.schedule.minutes * 60_000;
    }
    if (this.cron !== undefined) {
      const next = this.cron.nextRunAt(routine.schedule.expr, routine.lastRun ?? now - 60_000, this.timezone);
      return next.ok && next.atMs !== null && next.atMs <= now;
    }
    return RoutineScheduler.matchesCron(routine.schedule.expr, new Date(now), this.timezone ?? 'UTC');
  }

  private mutate(change: (store: RoutineStoreData) => boolean): boolean {
    const lock = new FileLock(this.storePath, { waitMs: 2_000, leaseMs: 10_000 });
    let changed = false;
    const completed = lock.withLock((guard) => {
      const store = this.store.load();
      changed = change(store);
      if (changed) this.store.save(store, guard);
    });
    if (!completed) throw new AttestError(ErrorCode.CONFLICT, 'Routine store is locked by another writer');
    return changed;
  }

  private isScheduleValid(schedule: RoutineSchedule): boolean {
    if (schedule.kind === 'interval') {
      return Number.isFinite(schedule.minutes) && schedule.minutes >= 1;
    }
    if (this.cron === undefined) return CronExpression.parse(schedule.expr) !== undefined;
    try {
      return this.cron.validate(schedule.expr).ok;
    } catch {
      return false;
    }
  }

  private static limitOf(
    override: number | undefined,
    bound: { readonly value: number; readonly min: number; readonly max: number },
    name: string,
  ): number {
    const value = override ?? bound.value;
    if (!Number.isInteger(value) || value < bound.min || value > bound.max) {
      throw new AttestError(
        ErrorCode.INVALID_ARGUMENT,
        `${name} 必须是 ${String(bound.min)}～${String(bound.max)} 的整数`,
      );
    }
    return value;
  }

  /** 计算第 n 次失败后的指数退避毫秒数。 */
  private failedRun(routine: Routine, at: number, failure: string): Routine {
    const attempt = routine.attemptCount ?? 1;
    const terminal = attempt >= this.retry.maxAttempts;
    const exponent = Math.max(0, Math.min(30, attempt - 1));
    const delay = Math.min(this.retry.maxDelayMs, this.retry.baseDelayMs * 2 ** exponent);
    return {
      ...routine, lastFailure: failure, nextAttemptAt: terminal ? undefined : at + delay,
      terminalFailure: terminal ? failure : undefined,
      leaseUntil: undefined, leaseId: undefined, attemptId: undefined, attemptDefinitionId: undefined, reconcileRequired: undefined,
      ...(terminal ? { occurrenceId: undefined, idempotencyKey: undefined } : {}),
    };
  }

  /** 展开 cron 单字段；非法字段返回空集合。 */
  public static expandField(field: string, min: number, max: number): Set<number> {
    return CronExpression.expandField(field, min, max) ?? new Set<number>();
  }

  /** 判断 cron 是否命中指定时区的某一分钟。 */
  public static matchesCron(expr: string, date: Date, timezone = 'UTC'): boolean {
    return CronExpression.parse(expr)?.matches(date, timezone) ?? false;
  }
}

const busy = (routine: Routine): boolean => routine.attemptId !== undefined || routine.leaseId !== undefined
  || routine.reconcileRequired !== undefined || routine.nextAttemptAt !== undefined;

const successfulRun = (routine: Routine, at: number): Routine => ({
  ...routine, lastRun: at, nextAttemptAt: undefined, attemptCount: 0, lastFailure: undefined, terminalFailure: undefined,
  leaseUntil: undefined, leaseId: undefined, attemptId: undefined, reconcileRequired: undefined,
  occurrenceId: undefined, idempotencyKey: undefined, attemptDefinitionId: undefined,
});

const expiredLease = (routine: Routine): Routine => ({
  ...routine, leaseUntil: undefined, leaseId: undefined, attemptId: routine.attemptId ?? routine.leaseId,
  reconcileRequired: `attempt outcome unknown: ${routine.attemptId ?? routine.leaseId}`,
});
