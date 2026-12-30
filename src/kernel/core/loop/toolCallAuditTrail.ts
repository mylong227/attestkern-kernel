import { createHash } from 'node:crypto';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import { Jcs } from '../../../foundation/jcs.ts';
import type { AuditRecorderPort } from '../../../contracts/ports/receipts/auditRecorderPort.ts';
import type { ConformalSnapshotIdPort } from '../../../contracts/ports/security/conformalSnapshotIdPort.ts';
import type { CalibrationUnitsJournalPort } from '../../../contracts/ports/receipts/calibrationUnits/calibrationUnitsJournalPort.ts';
import type { ConformalDecisionEvidence } from '../../../contracts/ports/security/conformalEvidence/conformalDecisionEvidence.ts';
import type { ConformalEvidenceSource } from '../../../contracts/ports/security/conformalEvidence/conformalEvidenceSource.ts';
import type { CalibrationUnitsEvidence } from '../../../contracts/ports/receipts/calibrationUnits/calibrationUnitsEvidence.ts';
import type {
  AuditCalibrationSnapshotRecord,
  AuditDecisionResult,
} from '../../../contracts/ports/receipts/auditRecord.ts';
import type { AuthorizationToken } from '../../../contracts/ports/receipts/authorizationToken.ts';
import type { ToolApprovalEvent } from '../../../contracts/ports/runtime/toolGatePort.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { StepAccountingDeps } from '../stepTypes/stepAccountingDeps.ts';
import { StepApprovalAuditor } from './stepApprovalAuditor.ts';

/** 快照 id 去重窗口（只需覆盖「同一批无新观测的连续放行」；超限 FIFO 淘汰防内存滞留）。 */
const MAX_WRITTEN_SNAPSHOTS = 256;

/**
 * 工具调用的执行前审计轨迹（从 `StepToolExecutor` 抽出，控制类行数预算）。
 *
 * 职责边界：只做 AAT 证据的生产与暂存——请求摘要、门禁决策记录、共形证据/校准单元、
 * approval 记录；不参与门禁裁决与工具执行。`auditRecords !== true` 时全部零开销
 * （`audit` 为 undefined），与抽取前逐字一致。
 */
export class ToolCallAuditTrail {
  /** 执行前审计记录器（AAT；未开启时 undefined）。 */
  private readonly audit: AuditRecorderPort | undefined;
  /** 共形放行证据源（M47；未启用校准时 undefined）。 */
  private readonly conformalEvidence: ConformalEvidenceSource | undefined;
  /** 共形快照 id 端口（阶段4-d-6-b，ADR-007；与 conformalEvidence 同由组合根装配）。 */
  private readonly conformalSnapshotId: ConformalSnapshotIdPort | undefined;
  /** 校准单元 sidecar 增量规划器（M47；可选，缺省每回合全量）。 */
  private readonly journal: CalibrationUnitsJournalPort | undefined;
  /** 会话记录器（校准单元事件落盘）。 */
  private readonly recorder: StepAccountingDeps['recorder'];
  /** 策略快照哈希（AAT 决策记录字段）。 */
  private readonly policySnapshotHash: string;
  /** 审计主体（AAT principal，可选）。 */
  private readonly principal: string | undefined;
  /**
   * 已写过的校准快照 id（跨回合重复写同一快照是可接受的：复核器取首个；
   * 此集合只避免同批无新观测时重复落盘，FIFO 截断防止长会话滞留）。
   */
  private readonly writtenSnapshots = new Set<string>();
  /** 审批观测期间的请求摘要（callId → digest；供 approval 审计记录）。 */
  private readonly approvalDigests = new Map<string, string>();
  /** approval 审计记录生产者。 */
  private readonly approvalAuditor: StepApprovalAuditor;

  /**
   * @param deps 单步依赖契约（此处只消费审计/共形相关字段）。
   */
  public constructor(deps: StepAccountingDeps) {
    // 阶段3步骤3.2-b：审计链从注入工厂恢复（auditRecords 开启时必须注入，fail-closed）。
    if (deps.auditRecords === true && deps.auditRecorderFactory === undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, '审计记录已开启但未注入 auditRecorderFactory');
    }
    this.audit = deps.auditRecords === true
      ? deps.auditRecorderFactory?.fromSink(deps.recorder)
      : undefined;
    this.conformalEvidence = deps.conformalEvidence;
    this.conformalSnapshotId = deps.conformalSnapshotId;
    this.journal = deps.calibrationUnitsJournal;
    this.recorder = deps.recorder;
    this.policySnapshotHash = deps.policySnapshotHash ?? '';
    this.principal = deps.auditPrincipal;
    this.approvalAuditor = new StepApprovalAuditor(this.audit, this.policySnapshotHash);
  }

  /**
   * 审计记录器（CTA/委托等旁路需要与决策记录同一条链时取用）。
   * @returns 未开启审计时为 undefined。
   */
  public get auditRecorder(): AuditRecorderPort | undefined {
    return this.audit;
  }

  /**
   * 批次开始：清上一批未消费的共形证据（防跨回合同 callId 错配）并写 heartbeat。
   * @param sessionId 会话 id。
   * @returns 无返回值。
   */
  public beginBatch(sessionId: string): void {
    this.conformalEvidence?.discardSession?.(sessionId);
    if (this.audit !== undefined) {
      this.audit.append({ kind: 'heartbeat', at: new Date().toISOString() });
    }
  }

  /**
   * 审批观测器（按会话注册、只在本批存续；由调用方负责反注册）。
   * @returns 门禁观测回调。
   */
  public approvalObserver(): (event: ToolApprovalEvent) => void {
    return (event) =>
      this.approvalAuditor.note(event, this.approvalDigests.get(event.callId) ?? '');
  }

  /**
   * 请求摘要：`SHA-256(JCS({sessionId, tool, args}))`。
   * @param call 工具调用。
   * @param sessionId 会话 ID。
   * @returns 64 位十六进制摘要。
   */
  public digestOf(call: ToolCall, sessionId: string): string {
    return createHash('sha256')
      .update(Jcs.serialize({ sessionId, tool: call.name, args: call.arguments }), 'utf8')
      .digest('hex');
  }

  /**
   * 登记审批期间的请求摘要（approval 记录按 callId 关联）。
   * @param callId 调用 id。
   * @param digest 请求摘要。
   * @returns 无返回值。
   */
  public rememberDigest(callId: string, digest: string): void {
    this.approvalDigests.set(callId, digest);
  }

  /**
   * 遗忘审批请求摘要（门禁返回后立即清）。
   * @param callId 调用 id。
   * @returns 无返回值。
   */
  public forgetDigest(callId: string): void {
    this.approvalDigests.delete(callId);
  }

  /**
   * 取走本调用的共形放行证据；callId 被不同工具复用时不把 A 的放行归因到 B。
   * @param sessionId 会话 id。
   * @param callId 调用 id。
   * @param toolName 期望的工具名。
   * @returns 匹配的证据；无/不匹配时 undefined。
   */
  public takeConformal(
    sessionId: string,
    callId: string,
    toolName: string,
  ): ConformalDecisionEvidence | undefined {
    const taken = this.conformalEvidence?.takeEvidence(sessionId, callId);
    if (taken === undefined) return undefined;
    if (taken.toolName !== toolName) {
      this.recorder.diagnostics?.warn('approval.conformal.evidence_mismatch', {
        callId,
        expected: toolName,
        actual: taken.toolName,
      });
      return undefined;
    }
    return taken;
  }

  /**
   * 写执行前审计决策记录（必须发生在工具执行之前）。
   * @param call 工具调用。
   * @param decision 门禁结果。
   * @param requestDigest 请求摘要。
   * @param sessionId 会话 id（sidecar 增量状态按会话隔离）。
   * @param authorization 单次授权令牌（可无）。
   * @param conformal 共形放行证据（仅放行的调用有）。
   * @returns 无返回值。
   */
  public recordDecision(
    call: ToolCall,
    decision: AuditDecisionResult,
    requestDigest: string,
    sessionId: string,
    authorization?: AuthorizationToken | undefined,
    conformal?: ConformalDecisionEvidence | undefined,
  ): void {
    if (this.audit === undefined) return;
    // fail-closed（与检索供给工厂同课）：有共形证据而组合根缺快照 id 端口 = 装配错误。
    if (conformal !== undefined && this.conformalSnapshotId === undefined) {
      throw new AttestError(
        ErrorCode.NOT_CONFIGURED,
        '存在共形放行证据但组合根未装配 conformalSnapshotId——core 只认端口，不现场构造摘要实现',
      );
    }
    const snapshotId =
      conformal !== undefined && this.conformalSnapshotId !== undefined
        ? this.conformalSnapshotId.snapshotId({
            effectClass: conformal.effectClass,
            alpha: conformal.alpha,
            minCalibration: conformal.minCalibration,
            units: conformal.unitsByClass[conformal.effectClass],
            globalDigest: conformal.calibrationDigest,
          })
        : undefined;
    // 先写 units 事件，再取时间戳写快照/决策：AAT 时序必须 units ≤ snapshot ≤ decision，
    // 否则 `AatExporter.verify` 会判 TIMESTAMP_REGRESSION。
    const at =
      conformal !== undefined && snapshotId !== undefined
        ? this.recordCalibrationEvidence(sessionId, conformal, snapshotId)
        : new Date().toISOString();
    const record = {
      kind: 'decision' as const,
      at,
      decisionId: `dec:${call.id}`,
      toolCallId: call.id,
      toolName: call.name,
      requestDigest,
      policySnapshotHash: this.policySnapshotHash,
      result: decision,
      defaultApplied: decision === 'allow' ? ('allow' as const) : ('deny' as const),
      failClosed: decision === 'unavailable',
      evaluatorId: conformal !== undefined ? 'tool-gate+conformal' : 'tool-gate',
      ...(this.principal !== undefined ? { principal: this.principal } : {}),
      ...(authorization !== undefined
        ? {
            authorizationId: authorization.authorizationId,
            validUntil: authorization.validUntil,
          }
        : {}),
      ...(conformal !== undefined
        ? {
            conformal: {
              alpha: conformal.alpha,
              threshold: conformal.threshold,
              riskScore: conformal.riskScore,
              effectClass: conformal.effectClass,
              calibrationDigest: conformal.calibrationDigest,
              classDigest: conformal.classDigest,
              calibrationSnapshotId: snapshotId ?? '',
              unitCount: conformal.unitCount,
              riskFeatures: conformal.riskFeatures,
              riskModelDigest: conformal.riskModelDigest,
            },
          }
        : {}),
    };
    this.audit.append(record);
  }

  /**
   * 追加一条委托审计记录（`StepDelegationGate.recordOf` 的产物）。
   * @param record 审计记录。
   * @returns 无返回值。
   */
  public appendDelegation(record: Parameters<AuditRecorderPort['append']>[0]): void {
    this.audit?.append(record);
  }

  /**
   * 写校准证据（M47）：先写单元 sidecar 事件，再写**小体积**快照审计记录。
   *
   * 顺序不可换：AAT 链序是「单元事件 → 快照记录 → 决策」；离线复核器先按
   * `baseSnapshotId` 还原 `unitsByClass`，再校验快照摘要/阈值。
   * 单元不进审计链（否则长会话每回合成本随快照数 × 单元数增长）。
   * @param sessionId 会话 id（增量状态按会话隔离）。
   * @param evidence 共形放行证据。
   * @param snapshotId 快照 id（与决策记录同一计算，避免二次哈希口径漂移）。
   * @returns 快照/决策共用的时间戳（在 units 事件之后生成，避免 AAT 时序回退）。
   */
  private recordCalibrationEvidence(
    sessionId: string,
    evidence: ConformalDecisionEvidence,
    snapshotId: string,
  ): string {
    if (this.audit === undefined) return new Date().toISOString();
    if (this.writtenSnapshots.has(snapshotId)) return new Date().toISOString();
    const units: CalibrationUnitsEvidence =
      this.journal !== undefined
        ? this.journal.plan(sessionId, snapshotId, evidence.unitsByClass)
        : {
            snapshotId,
            baseSnapshotId: null,
            mode: 'full',
            unitsByClass: evidence.unitsByClass,
          };
    this.recorder.calibrationUnits(units);
    this.journal?.commit(sessionId, snapshotId, evidence.unitsByClass);
    const at = new Date().toISOString();
    const snapshot: AuditCalibrationSnapshotRecord = {
      kind: 'calibration_snapshot',
      at,
      snapshotId,
      effectClass: evidence.effectClass,
      alpha: evidence.alpha,
      minCalibration: evidence.minCalibration,
      unitCount: evidence.unitCount,
      digest: evidence.classDigest,
      globalDigest: evidence.calibrationDigest,
      threshold: evidence.threshold,
    };
    this.audit.append(snapshot);
    this.writtenSnapshots.add(snapshotId);
    while (this.writtenSnapshots.size > MAX_WRITTEN_SNAPSHOTS) {
      const oldest = this.writtenSnapshots.values().next().value;
      if (oldest === undefined) break;
      this.writtenSnapshots.delete(oldest);
    }
    return at;
  }
}
