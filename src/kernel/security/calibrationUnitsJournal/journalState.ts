import type { CalibrationUnitsByClass } from '../../../contracts/ports/receipts/calibrationUnits/calibrationUnitsByClass.ts';

/** 一个会话最后一次写入的快照状态。 */
export interface JournalState {
  readonly snapshotId: string;
  readonly unitsByClass: CalibrationUnitsByClass;
}
