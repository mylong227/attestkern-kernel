import { existsSync, readFileSync, renameSync } from 'node:fs';
import { readFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { Routine } from '../../contracts/ports/schedule/routine.ts';
import type { RoutineSchedule } from '../../contracts/ports/schedule/routineSchedule.ts';
import { atomicFileWriter } from '../util/api/fileAccess.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import type { RoutineStoreData } from './routineStore/routineStoreData.ts';

/** routine 文件持久化：异步读、原子写、结构复核与损坏隔离。 */
export class RoutineStore {
  private static readonly CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;
  private static readonly STORE_SHAPE = Shape.objectOf({ routines: Shape.isArray });
  private static readonly SCHEDULE_SHAPE = Shape.objectOf({
    kind: Shape.literal('interval', 'cron'),
    minutes: Shape.optional(Shape.isNumber),
    expr: Shape.optional(Shape.isString),
  });
  private static readonly ROUTINE_SHAPE = Shape.objectOf({
    name: Shape.isString,
    prompt: Shape.isString,
    definitionId: Shape.optional(Shape.isString),
    attemptDefinitionId: Shape.optional(Shape.isString),
    resolution: Shape.optional(Shape.objectOf({
      attemptId: Shape.isString, definitionId: Shape.optional(Shape.isString),
      at: Shape.isNumber, ok: Shape.isBoolean, failure: Shape.isString,
    })),
    modelAdapter: Shape.isString,
    schedule: RoutineStore.SCHEDULE_SHAPE,
    lastRun: Shape.optional(Shape.isNumber),
    lastAttempt: Shape.optional(Shape.isNumber),
    nextAttemptAt: Shape.optional(Shape.isNumber),
    attemptCount: Shape.optional(Shape.isNonNegativeInt),
    lastFailure: Shape.optional(Shape.isString),
    terminalFailure: Shape.optional(Shape.isString),
    leaseUntil: Shape.optional(Shape.isNumber),
    leaseId: Shape.optional(Shape.isString),
    occurrenceId: Shape.optional(Shape.isString),
    idempotencyKey: Shape.optional(Shape.isString),
    attemptId: Shape.optional(Shape.isString),
    reconcileRequired: Shape.optional(Shape.isString),
    id: Shape.optional(Shape.isString),
    enabled: Shape.optional(Shape.isBoolean),
    scope: Shape.optional(Shape.isString),
    createdAt: Shape.optional(Shape.isString),
  });

  /**
   * @param path routines.json 路径。
   * @param scheduleValid 注入的 cron/interval 语义校验。
   */
  public constructor(
    private readonly path: string,
    private readonly scheduleValid: (schedule: RoutineSchedule) => boolean,
  ) {}

  /** 同步读取。 */
  public load(): RoutineStoreData {
    if (!existsSync(this.path)) return { routines: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.path, 'utf8'));
    } catch (error) {
      return this.quarantine('Routine store is not valid JSON', error);
    }
    const validation = this.validate(parsed);
    return 'reason' in validation
      ? this.quarantine(validation.reason)
      : { routines: validation.routines };
  }

  /** 异步读取，供 tick 热路径使用。 */
  public async loadAsync(): Promise<RoutineStoreData> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { routines: [] };
      return this.quarantineAsync('Routine store is unreadable', error);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      return this.quarantineAsync('Routine store is not valid JSON', error);
    }
    const validation = this.validate(parsed);
    return 'reason' in validation
      ? this.quarantineAsync(validation.reason)
      : { routines: validation.routines };
  }

  /** 同步原子写入。 */
  public save(store: RoutineStoreData, guard: () => void): void {
    atomicFileWriter.writeSync(this.path, JSON.stringify(store, null, 2), {
      durable: true,
      beforeRenameAttempt: () => guard(),
    });
  }

  /** 异步原子写入。 */
  public async saveAsync(store: RoutineStoreData, guard: () => void): Promise<void> {
    await atomicFileWriter.write(this.path, JSON.stringify(store, null, 2), {
      durable: true,
      beforeRenameAttempt: () => guard(),
    });
  }

  private validate(parsed: unknown): { readonly routines: Routine[] } | { readonly reason: string } {
    if (!RoutineStore.STORE_SHAPE(parsed)) {
      return { reason: 'Routine store does not match { routines: [] }' };
    }
    const routines: Routine[] = [];
    const identities = new Set<string>();
    const names = new Map<string, string>();
    for (const entry of parsed.routines) {
      if (!RoutineStore.isRoutine(entry)) return { reason: 'Routine store contains an invalid entry' };
      if (!this.scheduleValid(entry.schedule)) {
        return { reason: `Routine store contains an invalid schedule: ${entry.name}` };
      }
      const scope = entry.scope ?? 'daemon';
      const identity = RoutineStore.identityOf(entry.name, scope);
      if (identities.has(identity) || (names.has(entry.name) && names.get(entry.name) !== scope)) {
        return { reason: `Routine store contains duplicate or cross-scope name: ${entry.name}` };
      }
      identities.add(identity);
      names.set(entry.name, scope);
      routines.push(entry);
    }
    return { routines };
  }

  /** 持久化条目的结构守卫。 */
  public static isRoutine(value: unknown): value is Routine {
    if (!RoutineStore.ROUTINE_SHAPE(value)) return false;
    if (
      value.name.trim() === ''
      || value.modelAdapter.trim() === ''
      || RoutineStore.CONTROL_CHARACTERS.test(value.name)
      || (value.scope !== undefined && RoutineStore.CONTROL_CHARACTERS.test(value.scope))
    ) return false;
    for (const timestamp of [value.lastRun, value.lastAttempt, value.nextAttemptAt]) {
      if (timestamp !== undefined && (!Number.isFinite(timestamp) || timestamp < 0)) return false;
    }
    if (value.terminalFailure !== undefined && value.terminalFailure.trim() === '') return false;
    if (value.leaseUntil !== undefined && (!Number.isFinite(value.leaseUntil) || value.leaseUntil < 0)) return false;
    if (value.leaseId !== undefined && value.leaseId === '') return false;
    for (const identifier of [value.definitionId, value.attemptDefinitionId, value.resolution?.attemptId,
      value.occurrenceId, value.idempotencyKey, value.attemptId, value.reconcileRequired]) {
      if (identifier !== undefined && identifier.trim() === '') return false;
    }
    if (value.schedule.kind === 'interval') {
      return value.schedule.minutes !== undefined
        && Number.isFinite(value.schedule.minutes)
        && value.schedule.minutes >= 1;
    }
    return value.schedule.expr !== undefined && value.schedule.expr.trim() !== '';
  }

  private quarantine(reason: string, cause?: unknown): never {
    const target = this.quarantinePath();
    let isolated = false;
    try {
      renameSync(this.path, target);
      isolated = true;
    } catch {
      // 原文件保留，由错误报告说明隔离失败。
    }
    throw RoutineStore.corruptError(reason, isolated ? target : undefined, cause);
  }

  private async quarantineAsync(reason: string, cause?: unknown): Promise<never> {
    const target = this.quarantinePath();
    let isolated = false;
    try {
      await rename(this.path, target);
      isolated = true;
    } catch {
      // 原文件保留，由错误报告说明隔离失败。
    }
    throw RoutineStore.corruptError(reason, isolated ? target : undefined, cause);
  }

  private quarantinePath(): string {
    return `${this.path}.corrupt-${String(Date.now())}-${randomUUID()}`;
  }

  private static corruptError(reason: string, isolatedAt?: string, cause?: unknown): AttestError {
    const suffix = cause === undefined ? '' : `: ${String(cause)}`;
    const placement = isolatedAt === undefined ? ' (isolation failed)' : ` and isolated at ${isolatedAt}`;
    return new AttestError(ErrorCode.STORAGE_CORRUPT, `${reason}${placement}${suffix}`);
  }

  /** 跨 scope 唯一键；Scheduler 与 Store 共用同一口径，避免分隔符漂移导致租约错配。 */
  public static identityOf(name: string, scope: string): string {
    return `${name}\u0000${scope}`;
  }
}
