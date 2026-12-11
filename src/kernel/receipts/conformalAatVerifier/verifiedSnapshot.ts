import type { CalibrationUnitsByClass } from '../../../contracts/ports/receipts/calibrationUnits/calibrationUnitsByClass.ts';
import type { SnapshotMeta } from "./snapshotMeta.ts";

/** 已通过摘要/阈值校验的快照（缓存，避免同一快照多次重算）。 */
export interface VerifiedSnapshot {
  readonly meta: SnapshotMeta;
  readonly unitsByClass: CalibrationUnitsByClass;
}
