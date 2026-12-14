/** 单次执行结果。 */
export interface RoutineRunResult {
  readonly name: string;
  readonly leaseId: string;
  readonly ok: boolean;
  readonly at: number;
  readonly failure?: string | undefined;
}
