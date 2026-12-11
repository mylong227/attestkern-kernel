import type { CalibrationUnitsByClass } from './calibrationUnitsByClass.ts';

/** 首个快照（或发生淘汰/不可前缀追加时）：携带三类全量单元。 */
export interface CalibrationUnitsFullEvidence {
  readonly snapshotId: string;
  readonly baseSnapshotId: null;
  readonly mode: 'full';
  readonly unitsByClass: CalibrationUnitsByClass;
}
