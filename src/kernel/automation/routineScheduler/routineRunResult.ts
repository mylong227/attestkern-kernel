import type { RoutineClaim } from './routineClaim.ts';

/** 未派发的认领不产生业务结果。 */
export interface RoutineRunResult {
  readonly claim: RoutineClaim;
  readonly status: 'skipped' | 'succeeded' | 'failed' | 'unknown';
  readonly at: number;
  readonly failure?: string | undefined;
}
