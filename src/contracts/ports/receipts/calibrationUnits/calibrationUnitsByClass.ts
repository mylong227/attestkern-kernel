import type { CalibrationUnit } from "../../security/calibrationUnit.ts";
import type { ToolEffectClass } from "../../security/contextTaint.ts";

/** 三类校准单元（固定类序由 `CALIBRATION_CLASSES` 决定）。 */
export type CalibrationUnitsByClass = Readonly<
  Record<ToolEffectClass, readonly CalibrationUnit[]>
>;
