import type { AuditRecorderFactoryPort } from '../../../contracts/ports/receipts/auditRecorderFactoryPort.ts';
import type { ConformalEvidenceSource } from '../../../contracts/ports/security/conformalEvidence/conformalEvidenceSource.ts';
import type { ConformalSnapshotIdPort } from '../../../contracts/ports/security/conformalSnapshotIdPort.ts';
import type { CalibrationUnitsJournalPort } from '../../../contracts/ports/receipts/calibrationUnits/calibrationUnitsJournalPort.ts';
import type { SessionRecorder } from '../sessionRecorder.ts';

/** 一次工具调用的审计身份和校准证据。 */
export interface StepAccountingDeps {
  /** 会话事件记录器（本步的输入投影与输出落盘都经它）。 */
  readonly recorder: SessionRecorder;
  /** 审计记录里的授权主体（可选；AAT principal）。 */
  readonly auditPrincipal: string | undefined;
  /**
   * 是否写执行前审计决策记录（AAT；默认关，`AttestKernel.create` 缺省开）。
   * 开启后 `StepToolExecutor` 在门禁裁决后、执行前追加 `audit` 事件。
   */
  readonly auditRecords: boolean | undefined;
  /**
   * 审计记录器工厂（阶段3步骤3.2-b；auditRecords 开启时必须注入）：core 从本端口恢复审计链，
   * 不 import `AuditRecorder` 实现。由 AgentStepAssembler 从 runtime 透传。
   */
  readonly auditRecorderFactory: AuditRecorderFactoryPort | undefined;
  /** 本会话策略快照哈希（决策记录绑定；未启用审计时忽略）。 */
  readonly policySnapshotHash: string | undefined;
  /**
   * 共形放行证据源（M47，可选）：与 `calibration` 同一实例，执行器在门禁返回后
   * 取走证据并写入 AAT。缺省 undefined ⇒ 零开销跳过（M45 行为不变）。
   */
  readonly conformalEvidence: ConformalEvidenceSource | undefined;
  /**
   * 校准单元 sidecar 增量规划器（M47，可选）：会话级持有，跨回合保留基线；
   * 缺省 undefined ⇒ 每回合首个快照写全量（仍正确，只是少了增量优化）。
   */
  readonly calibrationUnitsJournal: CalibrationUnitsJournalPort | undefined;
  /**
   * 共形快照 id 端口（阶段4-d-6-b，ADR-007）：AAT 决策记录的 calibrationSnapshotId 计算。
   * 由组合根装配；存在共形证据而缺注入时 fail-closed（NOT_CONFIGURED）。
   */
  readonly conformalSnapshotId: ConformalSnapshotIdPort | undefined;
}
