/**
 * Agent Audit Trail（AAT）导出形状（IETF draft-sharif-agent-audit-trail-09 的可实现子集）。
 *
 * 本文件只定义**导出/复核**所需的数据形状；内核内部仍以 `audit` 事件为事实源。
 * 诚实边界：AAT 草案是个人稿、未获 IETF 背书；本实现覆盖
 * `record_phase` / `decision` / `principal` / 链式哈希 / 会话关闭，**不覆盖**
 * tombstone 内容擦除、后量子签名、硬件证明与闭源模型的决策可复现。
 */

/** AAT 动作类型（草案 action type registry 的子集）。 */
export type AatActionType =
  | 'tool_call'
  | 'tool_response'
  | 'decision'
  | 'delegation'
  | 'escalation'
  | 'error'
  | 'lifecycle';

/** AAT 结果值（草案 outcome registry）。 */
export type AatOutcome = 'success' | 'failure' | 'timeout' | 'denied' | 'escalated';

/** 记录相对于被记录动作的时序。 */
export type AatRecordPhase = 'pre_execution' | 'post_execution' | 'concurrent';

/** 信任等级（L0 无验证 … L4 双向认证 + 吊销检查）。 */
export type AatTrustLevel = 'L0' | 'L1' | 'L2' | 'L3' | 'L4';

/** 可选的记录签名（本实现当前不签发；字段保留以对齐草案）。 */
export interface AatSignature {
  readonly alg: 'Ed25519' | 'ES256';
  readonly signerKid: string;
  readonly value: string;
}

/** 一条 AAT 审计记录。 */
export interface AatRecord {
  readonly recordId: string;
  readonly timestamp: string;
  readonly agentId: string;
  readonly agentVersion: string;
  readonly sessionId: string;
  readonly actionType: AatActionType;
  readonly actionDetail: Readonly<Record<string, unknown>>;
  readonly outcome: AatOutcome;
  readonly trustLevel: AatTrustLevel;
  readonly parentRecordId: string | null;
  readonly prevHash: string | null;
  /** 授权主体（AAT -07 起至少应记录；缺失时复核器如实报 `principal_missing`）。 */
  readonly principal?: string | undefined;
  /** 会话内序号（存在则必须从 0 起、逐条 +1）。 */
  readonly sequenceNumber?: number | undefined;
  /** 记录相位；`decision` 的 denied/escalated 必须是 pre_execution。 */
  readonly recordPhase?: AatRecordPhase | undefined;
  /** 指向授权决策记录（动作记录与决策绑定）。 */
  readonly authorizationRecordId?: string | undefined;
  readonly signature?: AatSignature | undefined;
}

/** AAT 复核问题码。 */
export type AatProblemCode =
  | 'MISSING_FIELD'
  | 'UNKNOWN_ACTION_TYPE'
  | 'CHAIN_BROKEN'
  | 'DUPLICATE_RECORD_ID'
  | 'SESSION_MISMATCH'
  | 'PRE_EXECUTION_REQUIRED'
  | 'PRINCIPAL_MISSING'
  | 'TIMESTAMP_REGRESSION'
  | 'SEQUENCE_GAP'
  | 'AUTHORIZATION_REUSED';

/** 单条复核问题。 */
export interface AatProblem {
  readonly code: AatProblemCode;
  readonly recordId?: string | undefined;
  readonly detail: string;
}

/** 复核结论。 */
export interface AatVerdict {
  readonly ok: boolean;
  readonly problems: readonly AatProblem[];
  /** 会话级锚（最后一条记录里的 `session_hash`；无关闭记录时按记录数组重算）。 */
  readonly sessionHash: string;
}

/** 可靠性报告投影（由 `ReliabilityReports.summaryForAat` 生成）。 */
export interface AatReliabilitySummary {
  readonly generatedAt: string;
  readonly sampleSize: number;
  readonly passAt1: number;
  readonly passAtK: boolean;
  readonly passAllK: boolean;
  readonly tokensPerSolved: number | null;
  /** 报告 JCS SHA-256（与报告本体可交叉复核）。 */
  readonly digest: string;
}

/** 构建选项。 */
export interface BuildAatOptions {
  /** Agent 身份 URI（缺省 `urn:agent:omniharness`）。 */
  readonly agentId?: string | undefined;
  /** Agent 版本（缺省内核 API_VERSION）。 */
  readonly agentVersion?: string | undefined;
  /** 授权主体（可选；写入每条记录）。 */
  readonly principal?: string | undefined;
  /** 信任等级（缺省 L0：不伪造已认证）。 */
  readonly trustLevel?: AatTrustLevel | undefined;
  /** 记录 ID 工厂（测试注入确定性 ID；缺省 randomUUID）。 */
  readonly idFactory?: (() => string) | undefined;
  /** 关闭记录的时钟（测试注入）。 */
  readonly now?: Date | undefined;
  /** 可靠性报告摘要（可选；追加入 AAT lifecycle 记录）。 */
  readonly reliability?: AatReliabilitySummary | undefined;
  /**
   * 是否把 `calibration_units` sidecar 写进 AAT（M47，缺省 true）。
   *
   * true ⇒ 导出包自足，`ConformalAatVerifier` 可按 full/delta 还原三类单元并重算；
   * false ⇒ 只写快照元数据，复核器报 `CONFORMAL_UNITS_MISSING`（不静默通过）。
   */
  readonly includeCalibrationUnits?: boolean | undefined;
}

/** 构建结果。 */
export interface BuildAatResult {
  readonly records: readonly AatRecord[];
  readonly sessionHash: string;
}
