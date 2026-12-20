import type { CalibrationEffectClass } from './calibrationEffectClass.ts';

export type { CalibrationEffectClass };

/** 校准快照（离线可复核：digest 决定阈值，digest 由单元决定）。 */
export interface CalibrationSnapshot {
  /** 各类单元数。 */
  readonly counts: Readonly<Record<CalibrationEffectClass, number>>;
  /** 校准集摘要（SHA-256(JCS(units))；空集为全零）——阈值可由它离线重算。 */
  readonly digest: string;
}
