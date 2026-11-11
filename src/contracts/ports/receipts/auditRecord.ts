import type { PolicySnapshot } from '../runtime/policySnapshot.ts';
import type { SessionEvent } from '../runtime/event/sessionEvent.ts';
import type {
  TaintLevel,
  ToolEffectClass,
} from '../security/contextTaint.ts';
import type { RiskFeatures } from '../security/toolIntent.ts';

/** 审计记录种类（本仓内部链；AAT 导出时映射为 action_type / lifecycle event）。 */
export type AuditRecordKind =
  | 'policy_snapshot'
  | 'decision'
  | 'approval'
  | 'delegation'
  | 'heartbeat'
  | 'tombstone'
  | 'context_taint'
  | 'calibration_snapshot';

/** 门禁决策结果（与 AAT 的 evaluation result 对齐）。 */
export type AuditDecisionResult =
  | 'allow'
  | 'deny'
  | 'require_approval'
  | 'no_rule'
  | 'unavailable';

/** 策略快照记录：会话开始/策略变化时写入。 */
export interface AuditPolicySnapshotRecord {
  readonly kind: 'policy_snapshot';
  /** ISO-8601 时间。 */
  readonly at: string;
  readonly snapshot: PolicySnapshot;
}

/**
 * 共形放行证据（M47）：一次「审批升级被统计放行」的决策字段。
 *
 * 只描述**审批层**的放行依据；最终执行结果仍在 `AuditDecisionRecord.result` 里。
 * 沙箱/计划/污点等绝对面即使随后拒绝，本块仍如实保留「审批层当时放行了」。
 */
export interface ConformalDecisionRecord {
  /** 该类风险预算 α。 */
  readonly alpha: number;
  /** 放行阈值（判据 `riskScore < threshold`）。 */
  readonly threshold: number;
  /** 本次调用的确定性风险分。 */
  readonly riskScore: number;
  /** 效果类。 */
  readonly effectClass: ToolEffectClass;
  /** M45 全类合并校准集摘要（日志连续性）。 */
  readonly calibrationDigest: string;
  /** 该效果类校准单元摘要（离线重算口径）。 */
  readonly classDigest: string;
  /** 校准快照记录 id（同一链上前一条 `calibration_snapshot`）。 */
  readonly calibrationSnapshotId: string;
  /** 该类校准单元数。 */
  readonly unitCount: number;
  /** 风险分实际使用的特征向量（M47：离线重算 riskScore）。 */
  readonly riskFeatures: RiskFeatures;
  /** 风险权重模型摘要（权重文件变化时复核 fail-closed）。 */
  readonly riskModelDigest: string;
}

/**
 * 校准快照记录（M47）：只放**小元数据**，单元本体在 `calibration_units` 会话事件里。
 *
 * 快照 id 绑定类单元 + α + 最小校准量 + 全类摘要；审计链不哈希单元数组，
 * 因此每回合 `AuditRecorder.fromSink` 的成本与校准集大小无关。
 */
export interface AuditCalibrationSnapshotRecord {
  readonly kind: 'calibration_snapshot';
  readonly at: string;
  /** 快照 id = SHA-256(JCS({effectClass, alpha, minCalibration, units, globalDigest}))。 */
  readonly snapshotId: string;
  readonly effectClass: ToolEffectClass;
  readonly alpha: number;
  /** 最少校准单元数（复核下界）。 */
  readonly minCalibration: number;
  /** 该类校准单元数（单元本体见 `calibration_units` 事件）。 */
  readonly unitCount: number;
  /** 该类单元摘要 = SHA-256(JCS(该类 units))。 */
  readonly digest: string;
  /** 全类合并摘要 = `AutonomyCalibrator.snapshot().digest`（可由 unitsByClass 重算）。 */
  readonly globalDigest: string;
  /** 该快照算出的阈值（与决策阈值互相印证）。 */
  readonly threshold: number;
}

/** 执行前决策记录：`StepToolExecutor` 在门禁裁决后、执行前写入。 */
export interface AuditDecisionRecord {
  readonly kind: 'decision';
  readonly at: string;
  /** 决策 ID（同一工具调用的多次裁决共享；当前一调用一决策）。 */
  readonly decisionId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  /** JCS({tool,args,sessionId}) 的 SHA-256。 */
  readonly requestDigest: string;
  /** 本次决策所依据的策略快照哈希。 */
  readonly policySnapshotHash: string;
  readonly result: AuditDecisionResult;
  readonly defaultApplied: 'allow' | 'deny';
  /** 不可用（unavailable）时是否按 fail-closed 拒绝。 */
  readonly failClosed: boolean;
  readonly evaluatorId: string;
  /** 授权主体（可选；AAT 的 principal）。 */
  readonly principal?: string | undefined;
  /** 单次授权令牌 ID（AAT §6.4；allow 时签发）。 */
  readonly authorizationId?: string | undefined;
  /** 授权有效期（ISO；与令牌一致）。 */
  readonly validUntil?: string | undefined;
  /** 共形放行证据（M47；仅统计放行的调用存在）。 */
  readonly conformal?: ConformalDecisionRecord | undefined;
}

/** 审批请求/回答/覆盖记录（与决策分离，禁止事后合并）。 */
export interface AuditApprovalRecord {
  readonly kind: 'approval';
  readonly at: string;
  readonly approvalId: string;
  readonly decisionId: string;
  readonly requestDigest: string;
  readonly phase: 'request' | 'answer' | 'override';
  readonly result: 'pending' | 'approved' | 'rejected' | 'expired' | 'override';
  readonly by?: string | undefined;
  readonly expiresAt?: string | undefined;
  readonly reason?: string | undefined;
}

/** 委派记录：父 Agent → 子 Agent（AAT 的 delegation）。 */
export interface AuditDelegationRecord {
  readonly kind: 'delegation';
  readonly at: string;
  readonly delegationId: string;
  readonly parentAgentId: string;
  readonly childAgentId: string;
  /** 子权限的 JCS SHA-256（衰减后的 scope）。 */
  readonly scopeDigest: string;
  readonly expiresAt?: string | undefined;
  readonly principal?: string | undefined;
}

/** 心跳记录：证明会话在持续写审计流（AAT heartbeat）。 */
export interface AuditHeartbeatRecord {
  readonly kind: 'heartbeat';
  readonly at: string;
}

/** 上下文污点记录（CTA）：执行前记录本次调用的污点级 / 效果类 / 数据面 Merkle 根。 */
export interface AuditContextTaintRecord {
  readonly kind: 'context_taint';
  readonly at: string;
  readonly invocationId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly taintLevel: TaintLevel;
  readonly effectClass: ToolEffectClass;
  readonly dataPlaneMerkleRoot: string;
  readonly systemPromptDigest: string;
  readonly stepUpReceiptHash?: string | undefined;
}

/** 墓碑记录：内容被删除但链保留（AAT tombstone）。 */
export interface AuditTombstoneRecord {
  readonly kind: 'tombstone';
  readonly at: string;
  readonly targetRecordId: string;
  readonly reason: string;
}

/** 审计记录联合。 */
export type AuditRecord =
  | AuditPolicySnapshotRecord
  | AuditDecisionRecord
  | AuditApprovalRecord
  | AuditDelegationRecord
  | AuditHeartbeatRecord
  | AuditTombstoneRecord
  | AuditContextTaintRecord
  | AuditCalibrationSnapshotRecord;

/**
 * `audit` 事件载荷：记录 + 前序哈希 + 本记录哈希。
 *
 * `hash = SHA-256(JCS({ prevHash, record }))`；`prevHash` 为 null 表示链头。
 * 链在 `AuditRecorder.fromRecorder()` 构造时逐条复核，坏链 fail-closed。
 */
export interface AuditEventPayload {
  readonly record: AuditRecord;
  readonly prevHash: string | null;
  readonly hash: string;
}

/**
 * 审计事件汇（窄接口）：`AuditRecorder` 只依赖这两个动作，不反向依赖 core。
 *
 * `SessionRecorder` 结构上满足本接口；测试可用内存实现。
 */
export interface AuditEventSink {
  /** 会话全部事件（用于构造期逐条复核既有审计链）。 */
  allEvents(): readonly SessionEvent[];
  /** 追加一条审计事件（同步落日志 + 广播）。 */
  audit(payload: AuditEventPayload): SessionEvent;
}
