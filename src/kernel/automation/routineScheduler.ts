import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { CronSchedulePort } from '../../contracts/ports/schedule/cronSchedulePort.ts';
import type { Routine } from '../../contracts/ports/schedule/routine.ts';
import type { RoutineSchedulerOptions } from '../../contracts/ports/schedule/routineSchedulerOptions.ts';
import { AttestHome } from '../util/attestHome.ts';
import { FileLock } from '../util/concurrency/fileLock.ts';
import { log } from '../util/logger.ts';

/** 持久化 routine 调度器：cron/interval、跨进程锁、原子落盘与损坏隔离。 */
export class RoutineScheduler {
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

  /** 是否具备显式时区 cron 能力。 */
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
    });
  }

  /**
   * 删除指定 scope 下的任务。
   * @returns 是否实际删除。
   */
  public remove(name: string, scope = 'daemon'): boolean {
    let removed = false;
    this.mutate((store) => {
      const before = store.routines.length;
      store.routines = store.routines.filter(
        (item) => !(item.name === name && (item.scope ?? 'daemon') === scope),
      );
      removed = store.routines.length !== before;
    });
    return removed;
  }

  /** 标记任务执行时间；不存在时无操作。 */
  public markRun(name: string, at: number, scope = 'daemon'): void {
    if (!this.load().routines.some((item) => item.name === name && (item.scope ?? 'daemon') === scope)) {
      return;
    }
    this.mutate((store) => {
      store.routines = store.routines.map((item) =>
        item.name === name && (item.scope ?? 'daemon') === scope ? { ...item, lastRun: at } : item,
      );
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
          error: error instanceof Error ? error.message : String(error),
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
   * 执行一轮到期任务；先落 lastRun 再执行，单条失败不阻断其余任务。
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
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      for (const routine of due) {
        try {
          this.markRun(routine.name, Date.now(), scope);
        } catch (error) {
          log.warn('routine.tick.mark_failed', {
            name: routine.name,
            error: error instanceof Error ? error.message : String(error),
          });
          continue;
        }
        try {
          await run(routine);
        } catch (error) {
          log.warn('routine.tick.run_failed', {
            name: routine.name,
            error: error instanceof Error ? error.message : String(error),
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

  /** 读取存储；损坏文件隔离后 fail-closed。 */
  private load(): { routines: Routine[] } {
    if (!existsSync(this.storePath)) return { routines: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.storePath, 'utf8'));
    } catch (error) {
      const quarantine = `${this.storePath}.corrupt-${String(Date.now())}`;
      try {
        renameSync(this.storePath, quarantine);
      } catch {
        // 保留原始文件；错误仍向上抛出。
      }
      throw new AttestError(
        ErrorCode.STORAGE_CORRUPT,
        `Routine store is corrupt and was isolated at ${quarantine}: ${String(error)}`,
      );
    }
    if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as { routines?: unknown }).routines)) {
      return { routines: [] };
    }
    const raw = (parsed as { routines: unknown[] }).routines;
    const routines = raw.filter((entry): entry is Routine => RoutineScheduler.isRoutine(entry));
    if (routines.length !== raw.length) {
      log.warn('routine.store.invalid_entries', { skipped: raw.length - routines.length });
    }
    return { routines };
  }

  /** 在跨进程锁内完成读—改—原子写。 */
  private mutate(change: (store: { routines: Routine[] }) => void): void {
    const lock = new FileLock(this.storePath, { waitMs: 2000, leaseMs: 10_000 });
    const completed = lock.withLock((guard) => {
      const store = this.load();
      change(store);
      this.save(store, guard);
    });
    if (!completed) {
      throw new AttestError(ErrorCode.CONFLICT, 'Routine store is locked by another writer');
    }
  }

  /** 原子落盘。 */
  private save(store: { routines: Routine[] }, guard?: () => void): void {
    mkdirSync(dirname(this.storePath), { recursive: true });
    const temporary = `${this.storePath}.${String(process.pid)}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(store, null, 2), 'utf8');
      const fd = openSync(temporary, 'r+');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      guard?.();
      renameSync(temporary, this.storePath);
    } catch (error) {
      try {
        unlinkSync(temporary);
      } catch {
        // 临时文件可能尚未创建。
      }
      throw error;
    }
  }

  /** 持久化条目的最小形状守卫。 */
  private static isRoutine(value: unknown): value is Routine {
    if (typeof value !== 'object' || value === null) return false;
    const routine = value as Partial<Routine>;
    if (typeof routine.name !== 'string' || routine.name === '') return false;
    if (typeof routine.prompt !== 'string' || typeof routine.modelAdapter !== 'string') return false;
    if (routine.lastRun !== undefined && !Number.isFinite(routine.lastRun)) return false;
    if (routine.scope !== undefined && typeof routine.scope !== 'string') return false;
    const schedule = routine.schedule;
    if (typeof schedule !== 'object' || schedule === null) return false;
    if (schedule.kind === 'interval') return Number.isFinite(schedule.minutes) && schedule.minutes > 0;
    if (schedule.kind === 'cron') return typeof schedule.expr === 'string' && schedule.expr.trim() !== '';
    return false;
  }

  /** 展开 cron 单字段。 */
  public static expandField(field: string, min: number, max: number): Set<number> {
    const out = new Set<number>();
    for (const part of field.split(',')) {
      if (part === '*') {
        for (let value = min; value <= max; value += 1) out.add(value);
        continue;
      }
      let step = 1;
      let range = part;
      const slash = part.indexOf('/');
      if (slash >= 0) {
        step = Number.parseInt(part.slice(slash + 1), 10);
        if (Number.isNaN(step) || step < 1) step = 1;
        range = part.slice(0, slash);
      }
      let low = min;
      let high = max;
      const dash = range.indexOf('-');
      if (dash >= 0) {
        low = Number.parseInt(range.slice(0, dash), 10);
        high = Number.parseInt(range.slice(dash + 1), 10);
      } else if (range !== '*') {
        low = Number.parseInt(range, 10);
        high = low;
      }
      if (Number.isNaN(low) || Number.isNaN(high)) continue;
      low = Math.max(min, low);
      high = Math.min(max, high);
      for (let value = low; value <= high; value += step) out.add(value);
    }
    return out;
  }

  /** 判断 cron 是否命中指定时区的某一分钟。 */
  public static matchesCron(expr: string, date: Date, timezone = 'UTC'): boolean {
    const fields = expr.trim().split(/\s+/u);
    if (fields.length !== 5) return false;
    const parts = RoutineScheduler.zonedParts(date, timezone);
    if (parts === undefined) return false;
    const minute = RoutineScheduler.expandField(fields[0]!, 0, 59);
    const hour = RoutineScheduler.expandField(fields[1]!, 0, 23);
    const dayOfMonth = RoutineScheduler.expandField(fields[2]!, 1, 31);
    const month = RoutineScheduler.expandField(fields[3]!, 1, 12);
    const dayOfWeek = RoutineScheduler.expandField(fields[4]!, 0, 6);
    if (!minute.has(parts.minute) || !hour.has(parts.hour) || !month.has(parts.month)) return false;
    const domWild = fields[2]?.trim() === '*';
    const dowWild = fields[4]?.trim() === '*';
    const domHit = dayOfMonth.has(parts.day);
    const dowHit = dayOfWeek.has(parts.weekday);
    if (domWild && dowWild) return true;
    if (domWild) return dowHit;
    if (dowWild) return domHit;
    return domHit || dowHit;
  }

  /** 取指定时区的日历字段。 */
  private static zonedParts(
    date: Date,
    timezone: string,
  ): { readonly minute: number; readonly hour: number; readonly day: number; readonly month: number; readonly weekday: number } | undefined {
    try {
      const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hour12: false,
        minute: '2-digit',
        hour: '2-digit',
        day: '2-digit',
        month: '2-digit',
        weekday: 'short',
      });
      const values = new Map(formatter.formatToParts(date).map((part) => [part.type, part.value]));
      const minute = Number(values.get('minute'));
      const hour = Number(values.get('hour'));
      const day = Number(values.get('day'));
      const month = Number(values.get('month'));
      const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(values.get('weekday')!);
      if (![minute, hour, day, month].every(Number.isFinite)) {
        return undefined;
      }
      return { minute, hour, day, month, weekday };
    } catch {
      return undefined;
    }
  }
}
