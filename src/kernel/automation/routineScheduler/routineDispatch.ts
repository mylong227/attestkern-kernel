import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import type { Routine } from '../../../contracts/ports/schedule/routine.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { log } from '../../util/api/logging.ts';
import type { RoutineClaim } from './routineClaim.ts';
import type { RoutineRunResult } from './routineRunResult.ts';

/** 一个调度批次的运行状态。所有认领与结果提交仍由调度器在持久化锁内完成。 */
export class RoutineDispatch {
  private readonly controller = new AbortController();
  private readonly done = Promise.withResolvers<void>();
  private readonly active = new Map<RoutineClaim, AbortController>();
  private readonly finished: RoutineRunResult[] = [];
  private ready = Promise.withResolvers<void>();
  private heartbeat: Promise<void> | undefined;
  private requested = false;

  public constructor(
    private readonly driver: {
      readonly scope: string;
      readonly run: (routine: Routine, signal: AbortSignal) => Promise<void>;
    },
    private readonly policy: { readonly concurrency: number; readonly leaseMs: number },
    private readonly leases: {
      readonly scan: () => Promise<readonly Routine[]>;
      readonly claim: (due: readonly Routine[]) => Promise<readonly RoutineClaim[]>;
      readonly load: () => Promise<readonly Routine[]>;
      readonly renew: (active: readonly RoutineClaim[]) => Promise<ReadonlySet<RoutineClaim>>;
      readonly complete: (results: readonly RoutineRunResult[]) => Promise<void>;
    },
  ) {}

  /** 同一驱动的后续轮询合并为一次，不重入也不积压队列。 */
  public refresh(scope: string, run: (routine: Routine, signal: AbortSignal) => Promise<void>): void {
    if (scope !== this.driver.scope || run !== this.driver.run || this.controller.signal.aborted) return;
    this.requested = true;
    this.ready.resolve();
  }

  public stop(): Promise<void> {
    this.controller.abort(new AttestError(ErrorCode.CONFLICT, '调度已停止，待核对在途结果'));
    this.ready.resolve();
    return this.done.promise;
  }

  /** 仅为空闲槽位领取工作。一个任务没有返回时，其他任务仍能提交并继续补位。 */
  public async start(): Promise<void> {
    const pulse = setInterval(() => this.renew(), Math.max(100, Math.floor(this.policy.leaseMs / 3)));
    pulse.unref?.();
    try {
      let due = await this.leases.scan();
      let cursor = 0;
      const { signal } = this.controller;
      const { concurrency } = this.policy;
      while (!signal.aborted && (this.active.size || cursor < due.length || this.requested)) {
        if (this.requested && cursor >= due.length && this.active.size < concurrency) {
          this.requested = false;
          due = await this.leases.scan();
          cursor = 0;
          if (signal.aborted) break;
        }
        const window = due.slice(cursor, cursor + concurrency - this.active.size);
        cursor += window.length;
        if (window.length) await this.launch(window);
        // 并发编辑可能使整个窗口失效。仍有空位时继续查找，不要被唯一的慢任务挡住。
        if (!this.active.size || (!this.finished.length && this.active.size < concurrency
          && (cursor < due.length || this.requested))) continue;
        if (!this.finished.length && !signal.aborted) await this.ready.promise;
        this.ready = Promise.withResolvers<void>();
        const results = this.finished.splice(0);
        for (const result of results) this.active.delete(result.claim);
        if (results.length) await this.leases.complete(results);
      }
    } finally {
      clearInterval(pulse);
      try {
        await this.release();
      } finally {
        this.done.resolve();
      }
    }
  }

  private renew(): void {
    if (this.heartbeat || !this.active.size) return;
    const snapshot = new Map(this.active);
    this.heartbeat = this.leases.renew([...snapshot.keys()]).then(renewed => {
      for (const [claim, controller] of snapshot) {
        if (this.active.has(claim) && !renewed.has(claim)) {
          controller.abort(new AttestError(ErrorCode.CONFLICT, 'routine 租约已丢失'));
        }
      }
    }).catch((error: unknown) => {
      for (const controller of snapshot.values()) controller.abort(error);
      log.warn('routine.tick.renew_failed', { error: ErrorMessage.of(error) });
    }).finally(() => { this.heartbeat = undefined; });
  }

  private async launch(window: readonly Routine[]): Promise<void> {
    const claims = await this.leases.claim(window);
    if (!claims.length) return;
    const rows = await this.leases.load();
    for (const claim of claims) {
      const controller = new AbortController();
      this.active.set(claim, controller);
      const item = rows.find(candidate => claim.matches(candidate));
      if (this.controller.signal.aborted || !item?.leaseUntil || item.leaseUntil <= Date.now()) {
        this.finished.push({ claim, status: 'skipped', at: Date.now() });
      } else {
        void this.execute(claim, controller, () => this.driver.run(item, controller.signal)).then(result => {
          if (!this.active.has(claim)) return;
          this.finished.push(result);
          this.ready.resolve();
        });
      }
    }
  }

  private async release(): Promise<void> {
    for (const controller of this.active.values()) controller.abort(this.controller.signal.reason);
    const unresolved = [...this.active.keys()].map(claim => ({ claim, status: 'unknown' as const, at: Date.now() }));
    this.active.clear();
    await this.heartbeat;
    if (unresolved.length) await this.leases.complete(unresolved);
  }

  private async execute(
    claim: RoutineClaim, controller: AbortController, run: () => Promise<void>,
  ): Promise<RoutineRunResult> {
    try {
      controller.signal.throwIfAborted();
      await run();
      if (controller.signal.aborted) return { claim, status: 'unknown', at: Date.now() };
      return { claim, status: 'succeeded', at: Date.now() };
    } catch (error) {
      if (controller.signal.aborted) return { claim, status: 'unknown', at: Date.now() };
      const failure = ErrorMessage.of(error);
      log.warn('routine.tick.run_failed', { name: claim.leased.name, error: failure });
      return { claim, status: 'failed', at: Date.now(), failure };
    }
  }
}
