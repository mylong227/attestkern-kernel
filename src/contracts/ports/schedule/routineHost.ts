import type { Routine } from './routine.ts';

/** 由宿主提供执行回调。一个内核管理一个调度器，stop 等待当前批次退出。 */
export interface RoutineHost {
  add(routine: Routine): void;
  remove(name: string, scope?: string): boolean;
  list(): readonly Routine[];
  reconcile(name: string, outcome: {
    readonly attemptId: string;
    readonly ok: boolean;
    readonly at?: number;
    readonly failure?: string;
  }, scope?: string): boolean;
  start(run: (routine: Routine, signal: AbortSignal) => Promise<void>, tickMs?: number, scope?: string): void;
  tick(run: (routine: Routine, signal: AbortSignal) => Promise<void>, scope?: string): Promise<void>;
  stop(): Promise<void>;
}
