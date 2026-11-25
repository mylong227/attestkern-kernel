/**
 * 校准单元证据契约（M47：快照出审计链的 sidecar 事件）。
 *
 * 为什么不在 `calibration_snapshot` 审计记录里内联单元：审计链每回合会被
 * `AuditRecorder.fromSink` 逐条重算；把大数组放进链里会让长会话的每回合开销
 * 随「快照数 × 单元数」增长。单元改走**独立会话事件**：
 *
 * - 审计链只留小记录（摘要/阈值/计数/快照 id），哈希成本与单元数无关；
 * - 单元事件用「首个全量 + 后续增量」存储，总字节 O(基线 + 观测数)；
 * - AAT 导出把单元事件投影为 lifecycle 记录，离线复核器按 `base_snapshot_id`
 *   还原每个快照的完整 `unitsByClass`，再重算单类/全类摘要与阈值。
 */
export type { CalibrationUnitsByClass } from "./calibrationUnits/calibrationUnitsByClass.ts";

export type { CalibrationUnitsDeltaEvidence } from "./calibrationUnits/calibrationUnitsDeltaEvidence.ts";
export type { CalibrationUnitsEvidence } from "./calibrationUnits/calibrationUnitsEvidence.ts";
export type { CalibrationUnitsFullEvidence } from "./calibrationUnits/calibrationUnitsFullEvidence.ts";
