import type { PolicySnapshot } from '../runtime/policySnapshot.ts';
import type { SessionEvent } from '../runtime/event/sessionEvent.ts';
import type {
  TaintLevel,
  ToolEffectClass,
} from '../security/contextTaint.ts';

/** 审计记录种类（本仓内部链；AAT 导出时映射为 action_type / lifecycle event）。 */
export type AuditRecordKind =
  | 'policy_snapshot'
  | 'decision'
  | 'approval'
  | 'delegation'
  | 'heartbeat'
  | 'tombstone'
  | 'context_taint';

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
  | AuditContextTaintRecord;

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
