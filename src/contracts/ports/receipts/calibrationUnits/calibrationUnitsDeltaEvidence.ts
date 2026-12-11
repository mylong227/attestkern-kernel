import type { CalibrationUnitsByClass } from './calibrationUnitsByClass.ts';

/** 后续快照：只携带相对 `baseSnapshotId` 的追加单元（按类）。 */
export interface CalibrationUnitsDeltaEvidence {
  readonly snapshotId: string;
  readonly baseSnapshotId: string;
  readonly mode: 'delta';
  readonly appendedByClass: Partial<CalibrationUnitsByClass>;
}
