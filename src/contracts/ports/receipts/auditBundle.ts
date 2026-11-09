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
import type { ActionReceipt, ReceiptSignature } from './actionReceipt.ts';
import type { ExecutionCertificate } from './executionCertificate.ts';
import type { ExecutionGraph } from './executionGraph.ts';

import type { AatReliabilitySummary } from './aat.ts';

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
  /**
   * 可选：**issuer 全局回执链**（一行一条 ActionReceipt，按 seq 排序）。
   *
   * 为什么放在包级而不是会话级：内核的回执链是「单 issuer 单线性链」，跨会话共享；
   * 把它硬拆进 sessions 会破坏 `previousReceiptHash` 的连续性。证书里的
   * `{receiptCount, tailHash}` 因而表示**签发该证书时的链尾前缀**——复核时在全局链里
   * 按 count 取对应回执，比对尾哈希即可。
   */
  readonly receipts?: readonly ActionReceipt[] | undefined;
  /** 可选：可靠性报告摘要（运行级 pass@k/成本；与 AAT 同一投影）。 */
  readonly reliability?: AatReliabilitySummary | undefined;
}

/** 审计包复核问题码。 */
export type AuditBundleProblemCode =
  | 'MALFORMED_BUNDLE'
  /** 空包（sessions 为空）：空真值不得判 ok（2026-11-08 审计 P1）。 */
  | 'EMPTY_BUNDLE'
  | 'DUPLICATE_SESSION'
  | 'SESSION_MISMATCH'
  | 'CERTIFICATE_INVALID'
  | 'RECEIPTS_INVALID'
  | 'RECEIPT_BINDING_MISMATCH'
  | 'GRAPH_INVALID'
  | 'SIGNATURE_INVALID'
  | 'UNPROVEN_ORIGIN'
  /**
   * 未提供（或无法核对）带外承诺——只完成结构自洽复核（非结构层，不翻 ok）。
   *
   * 2026-11-08 审计 P1：没有签名/带外承诺时，「截断事件+回执再重算证书」可以自洽通过；
   * 复核结论必须显式声明这一点，而不是让 ok:true 被读成「完好未被篡改」。
   */
  | 'COMMITMENT_UNVERIFIED'
  /** 调用方给出的带外承诺（条数/尾哈希/事件条数）与实际不符——检出截断/改写（结构层）。 */
  | 'COMMITMENT_MISMATCH';

/** 单条问题。 */
export interface AuditBundleProblem {
  readonly code: AuditBundleProblemCode;
  readonly detail: string;
}

/** 复核结论。 */
export interface AuditBundleVerdict {
  /**
   * 结构/链/验签是否全部通过。
   *
   * 2026-11-08 审计 P1：空包恒 false（EMPTY_BUNDLE）；`COMMITMENT_UNVERIFIED` 属非结构层，
   * 不影响 ok——「ok:true 且 signatureChecked:false」表示**结构自洽但未证明未被篡改**。
   */
  readonly ok: boolean;
  readonly problems: readonly AuditBundleProblem[];
  /**
   * 签名材料是否**全部被检查且通过**（2026-11-08 审计 P1）。
   *
   * 无任何签名材料时恒 false——没查过绝不说成查过；有签名但缺信任根时由
   * `UNPROVEN_ORIGIN` 把整包判失败。
   */
  readonly signatureChecked?: boolean;
  /** 是否用调用方带外承诺核对过收据/事件（2026-11-08 审计 P1；无承诺时 false）。 */
  readonly commitmentChecked?: boolean;
}

/** 已签名审计包。 */
export interface SignedAuditBundle {
  readonly bundle: AuditBundle;
  readonly signature: ReceiptSignature;
}
