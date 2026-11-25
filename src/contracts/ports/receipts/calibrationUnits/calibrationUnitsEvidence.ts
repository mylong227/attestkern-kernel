import type { CalibrationUnitsDeltaEvidence } from "./calibrationUnitsDeltaEvidence.ts";
import type { CalibrationUnitsFullEvidence } from "./calibrationUnitsFullEvidence.ts";

/** 校准单元 sidecar 事件载荷。 */
export type CalibrationUnitsEvidence =
  | CalibrationUnitsFullEvidence
  | CalibrationUnitsDeltaEvidence;
