import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { CronSchedulePort } from '../../contracts/ports/schedule/cronSchedulePort.ts';
import type { Routine } from '../../contracts/ports/schedule/routine.ts';
import type { RoutineSchedule } from '../../contracts/ports/schedule/routineSchedule.ts';
import type { RoutineSchedulerOptions } from '../../contracts/ports/schedule/routineSchedulerOptions.ts';
import { AttestHome } from '../util/attestHome.ts';
import { AsyncFileLock } from '../util/concurrency/asyncFileLock.ts';
import { AtomicFileWriter } from '../util/concurrency/atomicFileWriter.ts';
import { FileLock } from '../util/concurrency/fileLock.ts';
import { ErrorMessage } from '../util/errorMessage.ts';
import { log } from '../util/logger.ts';
import { Shape } from '../util/shapeGuard/shape.ts';
import { CronExpression } from './cronExpression.ts';

/** 持久化 routine 调度器：严格 cron/interval、跨进程锁、原子落盘与损坏隔离。 */
export class RoutineScheduler {
  private static readonly STORE_SHAPE = Shape.objectOf({ routines: Shape.isArray });
  private static readonly SCHEDULE_SHAPE = Shape.objectOf({
    kind: Shape.literal('interval', 'cron'),
    minutes: Shape.optional(Shape.isNumber),
    expr: Shape.optional(Shape.isString),
  });
  private static readonly ROUTINE_SHAPE = Shape.objectOf({
    name: Shape.isString,
    prompt: Shape.isString,
    modelAdapter: Shape.isString,
    schedule: RoutineScheduler.SCHEDULE_SHAPE,
    lastRun: Shape.optional(Shape.isNumber),
    id: Shape.optional(Shape.isString),
    enabled: Shape.optional(Shape.isBoolean),
    scope: Shape.optional(Shape.isString),
    createdAt: Shape.optional(Shape.isString),
  });

  private readonly storePath: string;
  private readonly cron: CronSchedulePort | undefined;
  private readonly timezone: string | undefined;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  /**
   * @param storePath routines.json 路径；缺省为用户目录下 `routines.json`。
   * @param options cron 实现与时区。
   */
  public constructor(
    storePath: string = join(AttestHome.dir(), 'routines.json'),
    options: RoutineSchedulerOptions = {},
  ) {
    this.storePath = storePath;
    this.cron = options.cron;
    this.timezone = options.timezone;
  }

  /** 是否具备可注入 cron 能力。 */
  public timezoneAware(): boolean {
    return this.cron !== undefined;
  }

  /** 全部任务快照。 */
  public list(): Routine[] {
    return [...this.load().routines];
  }

  /**
   * 新增或覆盖一个 routine；同名跨 scope 拒绝。
   * @param routine 任务定义。
   */
  public add(routine: Routine): void {
    if (!RoutineScheduler.isRoutine(routine) || !this.isScheduleValid(routine.schedule)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `Invalid routine: ${routine.name}`);
    }
    this.mutate((store) => {
      const scope = routine.scope ?? 'daemon';
      const index = store.routines.findIndex(
        (item) => item.name === routine.name && (item.scope ?? 'daemon') === scope,
      );
      const conflict = store.routines.some(
        (item) => item.name === routine.name && (item.scope ?? 'daemon') !== scope,
      );
      if (conflict) {
        throw new AttestError(ErrorCode.ALREADY_EXISTS, `Routine name exists in another scope: ${routine.name}`);
      }
      if (index >= 0) {
        store.routines[index] = { ...routine, lastRun: store.routines[index]?.lastRun };
      } else {
        store.routines.push(routine);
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
      const before = store.routines.length;
      store.routines = store.routines.filter(
        (item) => !(item.name === name && (item.scope ?? 'daemon') === scope),
      );
      return store.routines.length !== before;
    });
  }

  /** 标记任务执行时间；不存在时无操作。 */
  public markRun(name: string, at: number, scope = 'daemon'): void {
    this.mutate((store) => {
      let updated = false;
      store.routines = store.routines.map((item) => {
        if (item.name !== name || (item.scope ?? 'daemon') !== scope) return item;
        updated = item.lastRun !== at;
        return updated ? { ...item, lastRun: at } : item;
      });
      return updated;
    });
  }

  /**
   * 返回当前到期任务。
   * @param now 判定时间。
   * @param scope 驱动方归属。
   */
  public runDue(now = Date.now(), scope = 'daemon'): Routine[] {
    const due: Routine[] = [];
    for (const routine of this.load().routines) {
      if (routine.enabled === false) continue;
      if ((routine.scope ?? 'daemon') !== scope) continue;
      if (this.isDue(routine, now)) due.push(routine);
    }
    return due;
  }

  /**
   * 启动周期检查；同一实例重复调用幂等。
   * @param run 到期回调。
   * @param tickMs 检查间隔。
   * @param scope 驱动方归属。
   */
  public start(
    run: (routine: Routine) => Promise<void>,
    tickMs = 30_000,
    scope = 'daemon',
  ): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      void this.tick(run, scope).catch((error: unknown) => {
        log.warn('routine.tick.failed', {
          error: ErrorMessage.of(error),
        });
      });
    }, tickMs);
    this.timer.unref?.();
  }

  /** 停止周期检查。 */
  public stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * 执行一轮到期任务；批量落 lastRun 后执行，单条失败不阻断其余任务。
   * @param run 到期回调。
   * @param scope 驱动方归属。
   */
  public async tick(run: (routine: Routine) => Promise<void>, scope = 'daemon'): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      let due: Routine[];
      try {
        due = this.runDue(Date.now(), scope);
      } catch (error) {
        log.warn('routine.tick.store_failed', {
          error: ErrorMessage.of(error),
        });
        return;
      }
      let marked: ReadonlySet<string>;
      try {
        marked = await this.markRuns(due, Date.now(), scope);
      } catch (error) {
        log.warn('routine.tick.mark_failed', {
          error: ErrorMessage.of(error),
        });
        return;
      }
      for (const routine of due) {
        if (!marked.has(routine.name)) continue;
        try {
          await run(routine);
        } catch (error) {
          log.warn('routine.tick.run_failed', {
            name: routine.name,
            error: ErrorMessage.of(error),
          });
        }
      }
    } finally {
      this.running = false;
    }
  }

  /** 单个任务到期判定。 */
  private isDue(routine: Routine, now: number): boolean {
    if (routine.lastRun !== undefined && now - routine.lastRun < 60_000) return false;
    if (routine.schedule.kind === 'interval') {
      const gap = routine.schedule.minutes * 60_000;
      return routine.lastRun === undefined || now - routine.lastRun >= gap;
    }
    if (this.cron !== undefined) {
      const next = this.cron.nextRunAt(
        routine.schedule.expr,
        routine.lastRun ?? now - 60_000,
        this.timezone,
      );
      return next.ok && next.atMs !== null && next.atMs <= now;
    }
    return RoutineScheduler.matchesCron(
      routine.schedule.expr,
      new Date(now),
      this.timezone ?? 'UTC',
    );
  }

  /** 读取存储；任何结构或语义损坏均隔离后 fail-closed。 */
  private load(): { routines: Routine[] } {
    if (!existsSync(this.storePath)) return { routines: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.storePath, 'utf8'));
    } catch (error) {
      return this.quarantine('Routine store is not valid JSON', error);
    }
    if (!RoutineScheduler.STORE_SHAPE(parsed)) {
      return this.quarantine('Routine store does not match { routines: [] }');
    }
    const raw = parsed.routines;
    const routines: Routine[] = [];
    const identities = new Set<string>();
    const names = new Map<string, string>();
    for (const entry of raw) {
      if (!RoutineScheduler.isRoutine(entry)) {
        return this.quarantine('Routine store contains an invalid entry');
      }
      if (!this.isScheduleValid(entry.schedule)) {
        return this.quarantine(`Routine store contains an invalid schedule: ${entry.name}`);
      }
      const scope = entry.scope ?? 'daemon';
      const identity = `${entry.name}\u0000${scope}`;
      if (identities.has(identity) || (names.has(entry.name) && names.get(entry.name) !== scope)) {
        return this.quarantine(`Routine store contains duplicate or cross-scope name: ${entry.name}`);
      }
      identities.add(identity);
      names.set(entry.name, scope);
      routines.push(entry);
    }
    return { routines };
  }

  /** 在跨进程锁内完成读—改—按需原子写。 */
  private mutate(change: (store: { routines: Routine[] }) => boolean): boolean {
    const lock = new FileLock(this.storePath, { waitMs: 2000, leaseMs: 10_000 });
    let changed = false;
    const completed = lock.withLock((guard) => {
      const store = this.load();
      changed = change(store);
      if (changed) this.save(store, guard);
    });
    if (!completed) {
      throw new AttestError(ErrorCode.CONFLICT, 'Routine store is locked by another writer');
    }
    return changed;
  }

  /** 异步批量标记，避免每个到期任务重复全量读写。 */
  private async markRuns(
    routines: readonly Routine[],
    at: number,
    scope: string,
  ): Promise<ReadonlySet<string>> {
    if (routines.length === 0) return new Set<string>();
    const names = new Set(routines.map((routine) => routine.name));
    return AsyncFileLock.run(this.storePath, async (guard) => {
      const store = this.load();
      const marked = new Set<string>();
      store.routines = store.routines.map((item) => {
        if ((item.scope ?? 'daemon') !== scope || !names.has(item.name)) return item;
        marked.add(item.name);
        return { ...item, lastRun: at };
      });
      if (marked.size > 0) this.save(store, guard);
      return marked;
    });
  }

  /** 原子落盘。 */
  private save(store: { routines: Routine[] }, guard: () => void): void {
    AtomicFileWriter.writeSync(this.storePath, JSON.stringify(store, null, 2), {
      durable: true,
      beforeRenameAttempt: () => guard(),
    });
  }

  /** cron/interval 语义复核。 */
  private isScheduleValid(schedule: RoutineSchedule): boolean {
    if (schedule.kind === 'interval') {
      return Number.isFinite(schedule.minutes) && schedule.minutes > 0;
    }
    if (this.cron === undefined) return CronExpression.parse(schedule.expr) !== undefined;
    try {
      return this.cron.validate(schedule.expr).ok;
    } catch {
      return false;
    }
  }

  /** 持久化条目的结构守卫。 */
  private static isRoutine(value: unknown): value is Routine {
    if (!RoutineScheduler.ROUTINE_SHAPE(value)) return false;
    const routine = value as Routine;
    if (routine.name.trim() === '' || routine.modelAdapter.trim() === '') return false;
    if (routine.lastRun !== undefined && routine.lastRun < 0) return false;
    if (routine.schedule.kind === 'interval') {
      return Number.isFinite(routine.schedule.minutes) && routine.schedule.minutes > 0;
    }
    return routine.schedule.expr.trim() !== '';
  }

  /** 隔离损坏文件并抛出机读错误。 */
  private quarantine(reason: string, cause?: unknown): never {
    const quarantine = `${this.storePath}.corrupt-${String(Date.now())}-${randomUUID()}`;
    let isolated = false;
    try {
      renameSync(this.storePath, quarantine);
      isolated = true;
    } catch {
      // 保留原始文件；错误仍向上抛出。
    }
    const suffix = cause === undefined ? '' : `: ${String(cause)}`;
    throw new AttestError(
      ErrorCode.STORAGE_CORRUPT,
      `${reason}${isolated ? ` and isolated at ${quarantine}` : ' (isolation failed)'}${suffix}`,
    );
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
