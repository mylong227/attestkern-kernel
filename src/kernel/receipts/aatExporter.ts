import { createHash, randomUUID } from 'node:crypto';
import { Jcs } from './jcs.ts';
import { API_VERSION } from '../../contracts/version.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type {
  AuditApprovalRecord,
  AuditCalibrationSnapshotRecord,
  AuditDecisionRecord,
  AuditDelegationRecord,
  AuditEventPayload,
  AuditPolicySnapshotRecord,
} from '../../contracts/ports/receipts/auditRecord.ts';
import type { CalibrationUnitsEvidence } from '../../contracts/ports/receipts/calibrationUnits.ts';
import type {
  AatActionType,
  AatOutcome,
  AatProblem,
  AatRecord,
  AatRecordPhase,
  AatTrustLevel,
  AatVerdict,
  BuildAatOptions,
  BuildAatResult,
} from '../../contracts/ports/receipts/aat.ts';

/** 单条事件的 AAT 投影（尚未分配 recordId / 链字段）。 */
interface ProjectedAat {
  readonly timestamp: string;
  readonly actionType: AatActionType;
  readonly actionDetail: Readonly<Record<string, unknown>>;
  readonly outcome: AatOutcome;
  readonly recordPhase: AatRecordPhase;
  readonly principal?: string | undefined;
  /** 决策记录对应的 toolCallId（用于把后续 tool_call 绑定到决策 recordId）。 */
  readonly decisionCallId?: string | undefined;
  /** tool_call 对应的 toolCallId（用于反查决策 recordId）。 */
  readonly authorizationCallId?: string | undefined;
}

/** 投影期状态：只在一次 build 内有效。 */
interface ProjectState {
  readonly toolNames: Map<string, string>;
  /** 是否把校准快照的完整单元写进 AAT（M47；缺省 true）。 */
  readonly includeCalibrationUnits: boolean;
}

/** AAT 导出/复核（纯静态、无 IO）。 */
export class AatExporter {
  private static readonly ACTION_TYPES: ReadonlySet<string> = new Set<AatActionType>([
    'tool_call',
    'tool_response',
    'decision',
    'delegation',
    'escalation',
    'error',
    'lifecycle',
  ]);

  private static readonly OUTCOMES: ReadonlySet<string> = new Set<AatOutcome>([
    'success',
    'failure',
    'timeout',
    'denied',
    'escalated',
  ]);

  private static readonly TRUST_LEVELS: ReadonlySet<string> = new Set<AatTrustLevel>([
    'L0',
    'L1',
    'L2',
    'L3',
    'L4',
  ]);

  private constructor() {}

  /**
   * 把内核事件流导出为 AAT 记录（含链式哈希与会话关闭记录）。
   * @param events 会话事件（按发生序）。
   * @param options 身份/主体/时钟/ID 工厂。
   * @returns 记录数组与会话级锚。
   */
  public static build(
    events: readonly SessionEvent[],
    options: BuildAatOptions = {},
  ): BuildAatResult {
    const sessionId = events[0]?.sessionId ?? 'unknown-session';
    const agentId = options.agentId ?? 'urn:agent:omniharness';
    const agentVersion = options.agentVersion ?? API_VERSION;
    const trustLevel: AatTrustLevel = options.trustLevel ?? 'L0';
    const idFactory = options.idFactory ?? randomUUID;
    const state: ProjectState = {
      toolNames: new Map<string, string>(),
      includeCalibrationUnits: options.includeCalibrationUnits ?? true,
    };
    const decisionRecordIdByCall = new Map<string, string>();
    const records: AatRecord[] = [];
    let prevHash: string | null = null;
    let parentRecordId: string | null = null;
    let sequence = 0;

    const push = (projected: ProjectedAat): AatRecord => {
      const recordId = idFactory();
      const authorizationRecordId =
        projected.authorizationCallId === undefined
          ? undefined
          : decisionRecordIdByCall.get(projected.authorizationCallId);
      const principal = projected.principal ?? options.principal;
      const record: AatRecord = {
        recordId,
        timestamp: projected.timestamp,
        agentId,
        agentVersion,
        sessionId,
        actionType: projected.actionType,
        actionDetail: projected.actionDetail,
        outcome: projected.outcome,
        trustLevel,
        parentRecordId,
        prevHash,
        sequenceNumber: sequence,
        recordPhase: projected.recordPhase,
        ...(principal !== undefined ? { principal } : {}),
        ...(authorizationRecordId !== undefined ? { authorizationRecordId } : {}),
      };
      records.push(record);
      if (projected.decisionCallId !== undefined) {
        decisionRecordIdByCall.set(projected.decisionCallId, recordId);
      }
      prevHash = AatExporter.hashOf(record);
      parentRecordId = recordId;
      sequence += 1;
      return record;
    };

    for (const event of events) {
      const projected = AatExporter.project(event, state);
      if (projected !== undefined) push(projected);
    }
    if (options.reliability !== undefined) {
      const summary = options.reliability;
      push({
        timestamp: (options.now ?? new Date()).toISOString(),
        actionType: 'lifecycle',
        actionDetail: {
          event: 'reliability_report',
          generated_at: summary.generatedAt,
          digest: summary.digest,
          sample_size: summary.sampleSize,
          pass_at_1: summary.passAt1,
          pass_at_k: summary.passAtK,
          pass_all_k: summary.passAllK,
          tokens_per_solved: summary.tokensPerSolved,
        },
        outcome: 'success',
        recordPhase: 'post_execution',
      });
    }
    const sessionHash = AatExporter.hashOfRecords(records);
    push({
      timestamp: (options.now ?? new Date()).toISOString(),
      actionType: 'lifecycle',
      actionDetail: {
        event: 'session_end',
        session_hash: sessionHash,
        record_count: records.length,
      },
      outcome: 'success',
      recordPhase: 'post_execution',
    });
    return { records, sessionHash };
  }

  /**
   * 离线复核 AAT 记录。
   * @param records 记录数组。
   * @param options `requirePrincipal` 为 true 时缺 principal 报问题（AAT -07 起为必填）。
   * @returns 结论（含全部问题码）。
   */
  public static verify(
    records: readonly AatRecord[],
    options: { readonly requirePrincipal?: boolean | undefined } = {},
  ): AatVerdict {
    const problems: AatProblem[] = [];
    const seen = new Set<string>();
    const decisionIds = new Set<string>();
    const authorizationIds = new Set<string>();
    let priorTimestamp = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < records.length; index += 1) {
      const record = records[index];
      if (record === undefined) {
        problems.push({ code: 'MISSING_FIELD', detail: `record at index ${String(index)} is missing` });
        continue;
      }
      const where = record.recordId;
      AatExporter.requireString(record.recordId, 'recordId', where, problems);
      AatExporter.requireString(record.timestamp, 'timestamp', where, problems);
      AatExporter.requireString(record.agentId, 'agentId', where, problems);
      AatExporter.requireString(record.agentVersion, 'agentVersion', where, problems);
      AatExporter.requireString(record.sessionId, 'sessionId', where, problems);
      if (!AatExporter.ACTION_TYPES.has(record.actionType)) {
        problems.push({
          code: 'UNKNOWN_ACTION_TYPE',
          recordId: where,
          detail: `unknown actionType: ${String(record.actionType)}`,
        });
      }
      if (!AatExporter.OUTCOMES.has(record.outcome)) {
        problems.push({
          code: 'UNKNOWN_ACTION_TYPE',
          recordId: where,
          detail: `unknown outcome: ${String(record.outcome)}`,
        });
      }
      if (!AatExporter.TRUST_LEVELS.has(record.trustLevel)) {
        problems.push({
          code: 'MISSING_FIELD',
          recordId: where,
          detail: `unknown trustLevel: ${String(record.trustLevel)}`,
        });
      }
      if (seen.has(record.recordId)) {
        problems.push({
          code: 'DUPLICATE_RECORD_ID',
          recordId: where,
          detail: 'recordId repeated',
        });
      }
      seen.add(record.recordId);
      if (record.sessionId !== records[0]?.sessionId) {
        problems.push({
          code: 'SESSION_MISMATCH',
          recordId: where,
          detail: `sessionId ${record.sessionId} != ${String(records[0]?.sessionId)}`,
        });
      }
      AatExporter.verifyChain(record, index, records, problems);
      const parsed = Date.parse(record.timestamp);
      if (Number.isFinite(parsed)) {
        if (parsed < priorTimestamp) {
          problems.push({
            code: 'TIMESTAMP_REGRESSION',
            recordId: where,
            detail: 'timestamp regressed',
          });
        }
        priorTimestamp = parsed;
      }
      if (record.sequenceNumber !== undefined) {
        if (record.sequenceNumber !== index) {
          problems.push({
            code: 'SEQUENCE_GAP',
            recordId: where,
            detail: `sequenceNumber expected ${String(index)}, got ${String(record.sequenceNumber)}`,
          });
        }
      }
      if (
        record.actionType === 'decision' &&
        (record.outcome === 'denied' || record.outcome === 'escalated') &&
        record.recordPhase !== 'pre_execution'
      ) {
        problems.push({
          code: 'PRE_EXECUTION_REQUIRED',
          recordId: where,
          detail: 'denied/escalated decision must be pre_execution',
        });
      }
      if (record.actionType === 'delegation' && record.outcome === 'denied' && record.recordPhase !== 'pre_execution') {
        problems.push({
          code: 'PRE_EXECUTION_REQUIRED',
          recordId: where,
          detail: 'denied delegation must be pre_execution',
        });
      }
      if (record.actionType === 'decision') decisionIds.add(record.recordId);
      if (record.actionType === 'decision') {
        const reused = AatExporter.authorizationReuse(record, authorizationIds);
        if (reused !== undefined) problems.push(reused);
      }
      if (record.authorizationRecordId !== undefined && !decisionIds.has(record.authorizationRecordId)) {
        problems.push({
          code: 'CHAIN_BROKEN',
          recordId: where,
          detail: `authorizationRecordId ${record.authorizationRecordId} does not resolve to an earlier decision`,
        });
      }
      if (options.requirePrincipal === true && record.principal === undefined) {
        problems.push({
          code: 'PRINCIPAL_MISSING',
          recordId: where,
          detail: 'principal is required',
        });
      }
    }
    const detail = records.at(-1)?.actionDetail['session_hash'];
    const sessionHash =
      typeof detail === 'string' ? detail : AatExporter.hashOfRecords(records);
    return { ok: problems.length === 0, problems, sessionHash };
  }

  /**
   * 单条记录的链哈希：`SHA-256(JCS(record))`。
   * @param record AAT 记录。
   * @returns 小写十六进制哈希。
   */
  public static hashOf(record: AatRecord): string {
    return AatExporter.sha256Jcs(record);
  }

  /**
   * 记录数组的会话锚：`SHA-256(JCS(records))`。
   * @param records AAT 记录数组。
   * @returns 小写十六进制哈希。
   */
  public static hashOfRecords(records: readonly AatRecord[]): string {
    return AatExporter.sha256Jcs(records);
  }

  /**
   * 把单条内核事件投影为 AAT 记录（不分配链字段）。
   * @param event 会话事件。
   * @param state 投影期状态。
   * @returns 投影；非审计动作返回 undefined。
   */
  private static project(event: SessionEvent, state: ProjectState): ProjectedAat | undefined {
    switch (event.type) {
      case 'session_meta':
        return AatExporter.projectSessionMeta(event);
      case 'audit':
        return AatExporter.projectAudit(event);
      case 'calibration_units':
        return AatExporter.projectCalibrationUnits(event, state);
      case 'tool_call':
        return AatExporter.projectToolCall(event, state);
      case 'tool_result':
        return AatExporter.projectToolResult(event, state);
      case 'question':
        return {
          timestamp: event.timestamp,
          actionType: 'escalation',
          actionDetail: { event: 'question', questions: (event.payload as { questions?: unknown }).questions ?? null },
          outcome: 'escalated',
          recordPhase: 'pre_execution',
        };
      case 'rollback': {
        const payload = event.payload as { callId?: unknown; ok?: unknown; note?: unknown };
        return {
          timestamp: event.timestamp,
          actionType: 'lifecycle',
          actionDetail: {
            event: 'rollback',
            call_id: typeof payload.callId === 'string' ? payload.callId : '',
            ok: payload.ok === true,
            note: typeof payload.note === 'string' ? payload.note : '',
          },
          outcome: payload.ok === true ? 'success' : 'failure',
          recordPhase: 'post_execution',
        };
      }
      default:
        return undefined;
    }
  }

  /**
   * 会话元数据 → genesis lifecycle 记录。
   * @param event session_meta 事件。
   * @returns 投影。
   */
  private static projectSessionMeta(event: SessionEvent): ProjectedAat {
    const payload = event.payload as {
      workspace?: unknown;
      model?: unknown;
      manifest?: { policySnapshotHash?: unknown; toolHash?: unknown };
    };
    const configHash =
      typeof payload.manifest?.policySnapshotHash === 'string'
        ? payload.manifest.policySnapshotHash
        : typeof payload.manifest?.toolHash === 'string'
          ? payload.manifest.toolHash
          : '';
    return {
      timestamp: event.timestamp,
      actionType: 'lifecycle',
      actionDetail: {
        event: 'session_start',
        workspace: typeof payload.workspace === 'string' ? payload.workspace : '',
        model: typeof payload.model === 'string' ? payload.model : '',
        config_hash: configHash,
      },
      outcome: 'success',
      recordPhase: 'pre_execution',
    };
  }

  /**
   * `audit` 事件 → AAT 记录（decision / escalation / delegation / lifecycle）。
   * @param event audit 事件。
   * @returns 投影。
   */
  private static projectAudit(event: SessionEvent): ProjectedAat {
    const payload = event.payload as AuditEventPayload;
    const record = payload.record;
    switch (record.kind) {
      case 'policy_snapshot':
        return AatExporter.projectPolicySnapshot(event, record);
      case 'decision':
        return AatExporter.projectDecision(event, record);
      case 'approval':
        return AatExporter.projectApproval(event, record);
      case 'delegation':
        return AatExporter.projectDelegation(event, record);
      case 'heartbeat':
        return {
          timestamp: event.timestamp,
          actionType: 'lifecycle',
          actionDetail: { event: 'heartbeat' },
          outcome: 'success',
          recordPhase: 'concurrent',
        };
      case 'tombstone':
        return {
          timestamp: event.timestamp,
          actionType: 'lifecycle',
          actionDetail: {
            event: 'tombstone',
            target_record_id: record.targetRecordId,
            reason: record.reason,
          },
          outcome: 'success',
          recordPhase: 'post_execution',
        };
      case 'calibration_snapshot':
        return AatExporter.projectCalibrationSnapshot(event, record);
      case 'context_taint':
        return {
          timestamp: event.timestamp,
          actionType: 'lifecycle',
          actionDetail: {
            event: 'context_taint',
            invocation_id: record.invocationId,
            tool_call_id: record.toolCallId,
            tool_name: record.toolName,
            taint_level: record.taintLevel,
            effect_class: record.effectClass,
            data_plane_merkle_root: record.dataPlaneMerkleRoot,
            system_prompt_digest: record.systemPromptDigest,
            ...(record.stepUpReceiptHash !== undefined
              ? { step_up_receipt_hash: record.stepUpReceiptHash }
              : {}),
          },
          outcome: 'success',
          recordPhase: 'pre_execution',
        };
      default:
        return AatExporter.exhaustiveAudit(record);
    }
  }

  private static projectPolicySnapshot(
    event: SessionEvent,
    record: AuditPolicySnapshotRecord,
  ): ProjectedAat {
    return {
      timestamp: event.timestamp,
      actionType: 'lifecycle',
      actionDetail: {
        event: 'configuration_change',
        snapshot_hash: record.snapshot.snapshotHash,
        rules: record.snapshot.rules,
      },
      outcome: 'success',
      recordPhase: 'pre_execution',
    };
  }

  /**
   * `calibration_units` 会话事件 → AAT lifecycle 记录（M47 sidecar）。
   *
   * 全量事件携带 `units_by_class`；增量事件携带 `appended_by_class` 与
   * `base_snapshot_id`。离线复核器按 base 引用还原，避免在链上重复大数组。
   * `includeCalibrationUnits=false` 时整条记录省略（复核器如实报缺失）。
   * @param event calibration_units 事件。
   * @param state 投影期状态。
   * @returns 投影；关闭单元导出时 undefined。
   */
  private static projectCalibrationUnits(
    event: SessionEvent,
    state: ProjectState,
  ): ProjectedAat | undefined {
    if (!state.includeCalibrationUnits) return undefined;
    const payload = event.payload as CalibrationUnitsEvidence;
    return {
      timestamp: event.timestamp,
      actionType: 'lifecycle',
      actionDetail: {
        event: 'calibration_units',
        snapshot_id: payload.snapshotId,
        base_snapshot_id: payload.baseSnapshotId,
        mode: payload.mode,
        ...(payload.mode === 'full'
          ? { units_by_class: payload.unitsByClass }
          : { appended_by_class: payload.appendedByClass }),
      },
      outcome: 'success',
      recordPhase: 'pre_execution',
    };
  }

  /**
   * `calibration_snapshot` 审计记录 → AAT lifecycle 记录（M47）。
   *
   * 快照只记录元数据；单元本体在同快照 id 的 `calibration_units` 事件里。
   * @param event audit 事件。
   * @param record 校准快照记录。
   * @returns 投影。
   */
  private static projectCalibrationSnapshot(
    event: SessionEvent,
    record: AuditCalibrationSnapshotRecord,
  ): ProjectedAat {
    return {
      timestamp: event.timestamp,
      actionType: 'lifecycle',
      actionDetail: {
        event: 'calibration_snapshot',
        snapshot_id: record.snapshotId,
        effect_class: record.effectClass,
        alpha: record.alpha,
        min_calibration: record.minCalibration,
        digest: record.digest,
        global_digest: record.globalDigest,
        threshold: record.threshold,
        unit_count: record.unitCount,
      },
      outcome: 'success',
      recordPhase: 'pre_execution',
    };
  }

  private static projectDecision(
    event: SessionEvent,
    record: AuditDecisionRecord,
  ): ProjectedAat {
    return {
      timestamp: event.timestamp,
      actionType: 'decision',
      actionDetail: {
        decision_type: 'authorization',
        decision_id: record.decisionId,
        tool_name: record.toolName,
        request_digest: record.requestDigest,
        policy_ref: record.policySnapshotHash,
        result: record.result,
        default_applied: record.defaultApplied,
        fail_closed: record.failClosed,
        evaluator_id: record.evaluatorId,
        ...(record.authorizationId !== undefined
          ? { authorization_id: record.authorizationId }
          : {}),
        ...(record.validUntil !== undefined ? { valid_until: record.validUntil } : {}),
        ...(record.conformal !== undefined
          ? {
              conformal: {
                alpha: record.conformal.alpha,
                threshold: record.conformal.threshold,
                risk_score: record.conformal.riskScore,
                effect_class: record.conformal.effectClass,
                calibration_digest: record.conformal.calibrationDigest,
                class_digest: record.conformal.classDigest,
                calibration_snapshot_id: record.conformal.calibrationSnapshotId,
                unit_count: record.conformal.unitCount,
                risk_features: {
                  tool_name: record.conformal.riskFeatures.toolName,
                  arg_keys: record.conformal.riskFeatures.argKeys,
                  intent_kind: record.conformal.riskFeatures.intentKind,
                  intent_risk: record.conformal.riskFeatures.intentRisk,
                  mutating: record.conformal.riskFeatures.mutating,
                },
                risk_model_digest: record.conformal.riskModelDigest,
              },
            }
          : {}),
      },
      outcome: AatExporter.outcomeOfDecision(record),
      recordPhase: 'pre_execution',
      decisionCallId: record.toolCallId,
      ...(record.principal !== undefined ? { principal: record.principal } : {}),
    };
  }

  private static projectApproval(
    event: SessionEvent,
    record: AuditApprovalRecord,
  ): ProjectedAat {
    return {
      timestamp: event.timestamp,
      actionType: 'escalation',
      actionDetail: {
        approval_id: record.approvalId,
        decision_id: record.decisionId,
        request_digest: record.requestDigest,
        phase: record.phase,
        result: record.result,
        ...(record.by !== undefined ? { by: record.by } : {}),
        ...(record.expiresAt !== undefined ? { expires_at: record.expiresAt } : {}),
        ...(record.reason !== undefined ? { reason: record.reason } : {}),
      },
      outcome:
        record.result === 'approved' || record.result === 'override'
          ? 'success'
          : record.result === 'pending'
            ? 'escalated'
            : 'denied',
      recordPhase: 'pre_execution',
    };
  }

  private static projectDelegation(
    event: SessionEvent,
    record: AuditDelegationRecord,
  ): ProjectedAat {
    return {
      timestamp: event.timestamp,
      actionType: 'delegation',
      actionDetail: {
        delegation_id: record.delegationId,
        parent_agent_id: record.parentAgentId,
        child_agent_id: record.childAgentId,
        scope_digest: record.scopeDigest,
        ...(record.expiresAt !== undefined ? { expires_at: record.expiresAt } : {}),
      },
      outcome: 'success',
      recordPhase: 'pre_execution',
      ...(record.principal !== undefined ? { principal: record.principal } : {}),
    };
  }

  private static projectToolCall(
    event: SessionEvent,
    state: ProjectState,
  ): ProjectedAat {
    const payload = event.payload as {
      callId?: unknown;
      name?: unknown;
      args?: unknown;
    };
    const callId = typeof payload.callId === 'string' ? payload.callId : '';
    const name = typeof payload.name === 'string' ? payload.name : '';
    state.toolNames.set(callId, name);
    return {
      timestamp: event.timestamp,
      actionType: 'tool_call',
      actionDetail: {
        tool_name: name,
        parameters_hash: AatExporter.sha256Jcs(payload.args ?? null),
      },
      outcome: 'success',
      recordPhase: 'pre_execution',
      authorizationCallId: callId,
    };
  }

  private static projectToolResult(
    event: SessionEvent,
    state: ProjectState,
  ): ProjectedAat {
    const payload = event.payload as {
      callId?: unknown;
      ok?: unknown;
      output?: unknown;
      error?: unknown;
    };
    const callId = typeof payload.callId === 'string' ? payload.callId : '';
    return {
      timestamp: event.timestamp,
      actionType: 'tool_response',
      actionDetail: {
        tool_name: state.toolNames.get(callId) ?? 'unknown',
        response_hash: AatExporter.sha256Jcs({
          ok: payload.ok === true,
          output: typeof payload.output === 'string' ? payload.output : '',
          error: typeof payload.error === 'string' ? payload.error : '',
        }),
        parent_call_id: callId,
      },
      outcome: payload.ok === true ? 'success' : 'failure',
      recordPhase: 'post_execution',
    };
  }

  private static outcomeOfDecision(record: AuditDecisionRecord): AatOutcome {
    if (record.result === 'allow') return 'success';
    if (record.result === 'require_approval') return 'escalated';
    if (record.result === 'deny') return 'denied';
    if (record.result === 'no_rule') {
      return record.defaultApplied === 'allow' ? 'success' : 'denied';
    }
    return record.failClosed ? 'denied' : 'success';
  }

  /**
   * 链完整性/父子绑定复核（genesis 与逐条 prevHash）。
   * @param record 当前记录。
   * @param index 下标。
   * @param records 全部记录。
   * @param problems 问题收集器。
   * @returns 无返回值。
   */
  private static verifyChain(
    record: AatRecord,
    index: number,
    records: readonly AatRecord[],
    problems: AatProblem[],
  ): void {
    if (index === 0) {
      if (record.prevHash !== null) {
        problems.push({
          code: 'CHAIN_BROKEN',
          recordId: record.recordId,
          detail: 'genesis prevHash must be null',
        });
      }
      if (record.parentRecordId !== null) {
        problems.push({
          code: 'CHAIN_BROKEN',
          recordId: record.recordId,
          detail: 'genesis parentRecordId must be null',
        });
      }
      return;
    }
    const prior = records[index - 1];
    if (prior === undefined) return;
    const expected = AatExporter.hashOf(prior);
    if (record.prevHash !== expected) {
      problems.push({
        code: 'CHAIN_BROKEN',
        recordId: record.recordId,
        detail: `prevHash expected ${expected}`,
      });
    }
    if (record.parentRecordId !== prior.recordId) {
      problems.push({
        code: 'CHAIN_BROKEN',
        recordId: record.recordId,
        detail: `parentRecordId expected ${prior.recordId}`,
      });
    }
  }

  /**
   * 单次授权复用检查（AAT §6.4）。
   * @param record 当前决策记录。
   * @param seen 已出现过的 authorizationId。
   * @returns 复用问题；首次出现返回 undefined。
   */
  private static authorizationReuse(
    record: AatRecord,
    seen: Set<string>,
  ): AatProblem | undefined {
    const authorizationId = record.actionDetail['authorization_id'];
    if (typeof authorizationId !== 'string' || authorizationId === '') return undefined;
    if (seen.has(authorizationId)) {
      return {
        code: 'AUTHORIZATION_REUSED',
        recordId: record.recordId,
        detail: `authorization ${authorizationId} reused`,
      };
    }
    seen.add(authorizationId);
    return undefined;
  }

  private static requireString(
    value: unknown,
    field: string,
    recordId: string,
    problems: AatProblem[],
  ): void {
    if (typeof value !== 'string' || value.length === 0) {
      problems.push({
        code: 'MISSING_FIELD',
        recordId,
        detail: `${field} is required`,
      });
    }
  }

  private static sha256Jcs(value: unknown): string {
    return createHash('sha256').update(Jcs.serialize(value), 'utf8').digest('hex');
  }

  /**
   * 穷尽检查：新增 `AuditRecord` 变体时编译期报错，避免导出器静默漏映射。
   * @param record never（穷尽后的剩余类型）。
   * @returns 永不返回。
   */
  private static exhaustiveAudit(record: never): ProjectedAat {
    throw new Error(`AAT_AUDIT_KIND_UNMAPPED: ${String((record as { kind?: unknown }).kind)}`);
  }
}
