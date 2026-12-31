import { Shape } from '../../foundation/shape/shape.ts';
import { randomUUID } from 'node:crypto';
import type {
  AatOutcome, AatRecord, AatTrustLevel, AatVerdict, BuildAatOptions, BuildAatResult,
} from '../../contracts/ports/receipts/aat/evidence.ts';
import type { AuditApprovalRecord, AuditCalibrationSnapshotRecord, AuditDecisionRecord, AuditDelegationRecord, AuditPolicySnapshotRecord } from '../../contracts/ports/receipts/auditRecord.ts';
import type { AuditEventPayload } from '../../contracts/ports/receipts/auditRecord/auditEventPayload.ts';
import type { CalibrationUnitsEvidence } from '../../contracts/ports/receipts/calibrationUnits/calibrationUnitsEvidence.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import { API_VERSION } from '../../contracts/version.ts';
import type { ProjectedAat } from "./aatExporter/projectedAat.ts";
import { AatHashing } from './aatHashing.ts';
import { AatVerifier } from './aatVerifier.ts';
import { PolicySnapshotBuilder } from '../governance/policySnapshotBuilder.ts';

import type { ProjectState } from "./aatExporter/projectState.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** AAT 导出/复核（纯静态、无 IO）。 */
export class AatExporter {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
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
    const first = events[0];
    // 事件流必须单会话：旧实现把所有记录统一改写成 `events[0].sessionId`，混合流里
    // 别的会话的决策/工具结果会被静默归到首个会话名下，且导出后复核器再也区分不出来。
    if (first !== undefined && events.some((event) => event.sessionId !== first.sessionId)) {
      throw new AttestError(
        ErrorCode.VERIFICATION_FAILED,
        `AAT 导出的事件流跨会话（首条 ${String(first.sessionId)}）：拒绝把多个会话归并成一条审计链`,
      );
    }
    const sessionId = first?.sessionId ?? 'unknown-session';
    const agentId = options.agentId ?? 'urn:agent:attestkern';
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
    return AatVerifier.verify(records, options);
  }

  /**
   * 单条记录的链哈希：`SHA-256(JCS(record))`。
   * @param record AAT 记录。
   * @returns 小写十六进制哈希。
   */
  public static hashOf(record: AatRecord): string {
    return AatHashing.hashOf(record);
  }

  /**
   * 记录数组的会话锚：`SHA-256(JCS(records))`。
   * @param records AAT 记录数组。
   * @returns 小写十六进制哈希。
   */
  public static hashOfRecords(records: readonly AatRecord[]): string {
    return AatHashing.hashOfRecords(records);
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
      case 'turn_verification': {
        const payload = Shape.isObject(event.payload) ? event.payload : {};
        const verification = Shape.isObject(payload['verification']) ? payload['verification'] : {};
        const review = Shape.isObject(payload['review']) ? payload['review'] : {};
        const phase = payload['phase'];
        // 旧记录可缺少阶段，只能交由宿主核对。缺失结构、未知版本或非法阶段不能被标记为成功。
        const failed = payload['schemaVersion'] !== 1
          || (phase !== undefined && phase !== 'returned' && phase !== 'interrupted')
          || payload['verificationState'] === 'failed' || verification['state'] === 'failed' || review['state'] === 'error'
          || (typeof review['blocking'] === 'number' && review['blocking'] > 0);
        const success = phase === 'returned' && payload['stopReason'] === 'converged'
          && verification['state'] === 'passed'
          && (payload['review'] == null || review['state'] === 'not-needed'
            || ((review['state'] === 'completed' || review['state'] === 'findings') && review['blocking'] === 0
              && review['coverage'] === 'complete'));
        return {
          timestamp: event.timestamp, actionType: 'lifecycle', recordPhase: 'post_execution',
          outcome: failed ? 'failure' : success ? 'success' : 'escalated',
          actionDetail: {
            event: 'turn_verification', scope: 'turn-summary', turn_id: payload['turnId'] ?? null,
            phase: phase ?? null, stop_reason: payload['stopReason'] ?? null,
            attempt_id: verification['attemptId'] ?? null, plan_id: verification['planId'] ?? null,
            verification: verification['state'] ?? null, review: review['state'] ?? null,
            remaining_runs: verification['remainingRuns'] ?? null,
          },
        };
      }
      case 'effect':
        { const payload = event.payload as { outcome?: unknown; decision?: unknown }; return { timestamp: event.timestamp, actionType: 'lifecycle', actionDetail: { event: 'effect', detail: event.payload }, outcome: ['failed', 'deny', 'error'].includes(String(payload.outcome ?? payload.decision)) ? 'failure' : 'success', recordPhase: 'post_execution' }; }
      case 'turn_interrupted':
      case 'turn_resumed':
        // R1：挂起/恢复是回合控制流锚，落 AAT lifecycle 记录（审计流没有看不见的步骤）。
        {
          const payload = event.payload as { requestId?: unknown; action?: unknown; reason?: unknown };
          return {
            timestamp: event.timestamp,
            actionType: 'lifecycle',
            actionDetail: {
              event: event.type,
              request_id: typeof payload.requestId === 'string' ? payload.requestId : '',
              ...(event.type === 'turn_resumed'
                ? { action: typeof payload.action === 'string' ? payload.action : '' }
                : { reason: typeof payload.reason === 'string' ? payload.reason : '' }),
            },
            outcome: 'success',
            recordPhase: 'pre_execution',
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
            // R4/p06-5：覆盖范围随根导出（离线复核者据此判断根承诺了多少内容）。
            ...(record.dataPlaneChunkCount !== undefined
              ? { data_plane_chunk_count: record.dataPlaneChunkCount }
              : {}),
            ...(record.dataPlaneTruncated !== undefined
              ? { data_plane_truncated: record.dataPlaneTruncated }
              : {}),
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
    const origin = PolicySnapshotBuilder.originOf(record.snapshot);
    return {
      timestamp: event.timestamp,
      actionType: 'lifecycle',
      actionDetail: {
        event: 'configuration_change',
        snapshot_hash: record.snapshot.snapshotHash,
        policy_origin: origin,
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
        decision_type: record.observationOnly ? 'observation' : 'authorization',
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
        ...(record.policySnapshotHash && { policy_ref: record.policySnapshotHash }),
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
        // R4/p06-2：令牌身份与签名 kid 必须落到导出面，否则离线复核者无法定位
        // 「这次委派用的是哪枚被验签/被吊销的令牌」。
        delegation_token_id: record.delegationTokenId,
        issuer_kid: record.issuerKid,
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
        parameters_hash: AatHashing.sha256Jcs(payload.args ?? null),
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
        response_hash: AatHashing.sha256Jcs({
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
   * 穷尽检查：新增 `AuditRecord` 变体时编译期报错，避免导出器静默漏映射。
   * @param record never（穷尽后的剩余类型）。
   * @returns 永不返回。
   */
  private static exhaustiveAudit(record: never): ProjectedAat {
    throw new AttestError(ErrorCode.INTERNAL_ERROR, `AAT_AUDIT_KIND_UNMAPPED: ${String((record as { kind?: unknown }).kind)}`);
  }
}
