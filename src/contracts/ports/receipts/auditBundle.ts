/**
 * 审计包（M16）：把「事件流 + 执行证书 + 回执链 + 执行图」打包成**可离线复核的单文件**。
 *
 * 为什么需要：M14/M15 提供的是零件——证书、图、回执包分散在调用方手里，收证方要自己
 * 拼装、自己知道先验哪一层。审计包是**交付物**：一个 JSON（或压缩包）即可交给第三方，
 * `verifyAuditBundle` 一次完成：
 *   1. 每个会话的事件流 ↔ 执行证书（完整性/顺序/条数/会话）；
 *   2. 每个会话的回执链 ↔ 证书里的链尾绑定（条数 + 尾哈希 + 可选签名）；
 *   3. 可选的执行图（节点证书/委派边/单根无环/图签名）；
 *   4. 可选的整包签名（防事后增删会话/图）。
 *
 * 诚实边界：整包签名不防签发方整体重写（无 witness 时）；回执/图签名只在给了信任根时
 * 才真正验签，否则如实标 `UNPROVEN_ORIGIN`。审计包不包含模型/工具的原始敏感载荷之外的
 * 任何「证明」——内容真实性仍由回执/锚定承担。
 */
import type { SessionEvent } from '../runtime/event.ts';
import type { ActionReceipt } from './actionReceipt.ts';
import type { ExecutionCertificate } from './executionCertificate.ts';
import type { ExecutionGraph } from './executionGraph.ts';

/** 单个会话的审计材料。 */
export interface AuditBundleSession {
  /** 会话 id（必须与事件/证书一致）。 */
  readonly sessionId: string;
  /** 完整事件流。 */
  readonly events: readonly SessionEvent[];
  /** 该会话的执行证书。 */
  readonly certificate: ExecutionCertificate;
  /** 该会话的回执链（可选；启用回执时给出）。 */
  readonly receipts?: readonly ActionReceipt[] | undefined;
}

/** 审计包（未签名）。 */
export interface AuditBundle {
  readonly version: 1;
  /** 导出时刻（ISO 8601）。 */
  readonly exportedAt: string;
  /** 会话材料（sessionId 唯一）。 */
  readonly sessions: readonly AuditBundleSession[];
  /** 可选：多运行谱系（节点必须与 sessions 一一对应）。 */
  readonly graph?: ExecutionGraph | undefined;
}

/** 审计包复核问题码。 */
export type AuditBundleProblemCode =
  | 'MALFORMED_BUNDLE'
  | 'DUPLICATE_SESSION'
  | 'SESSION_MISMATCH'
  | 'CERTIFICATE_INVALID'
  | 'RECEIPTS_INVALID'
  | 'RECEIPT_BINDING_MISMATCH'
  | 'GRAPH_INVALID'
  | 'SIGNATURE_INVALID'
  | 'UNPROVEN_ORIGIN';

/** 单条问题。 */
export interface AuditBundleProblem {
  readonly code: AuditBundleProblemCode;
  readonly detail: string;
}

/** 复核结论。 */
export interface AuditBundleVerdict {
  readonly ok: boolean;
  readonly problems: readonly AuditBundleProblem[];
}
