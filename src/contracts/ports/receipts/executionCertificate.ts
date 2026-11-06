/**
 * 执行证书契约（M14）：把「一次运行的事实」做成**离线可复核**的证明。
 *
 * ## 为什么在回执链之外还需要它
 *
 * 回执链证明「每个动作被签发方记录过」，但它不直接证明：
 *  - 事件流是否**完整**（有没有删掉中间/尾部事件）；
 *  - 事件顺序是否就是签发时的顺序；
 *  - 某个具体事件是否属于这次运行（无需拿到全部事件）。
 *
 * 执行证书把整条事件流 Merkle 化，并把根、条数、会话与回执链尾摘要绑在一起；
 * 收证方只需事件流（或某条事件的包含证明）+ 证书 + 信任根即可离线复核。
 *
 * 口径：这是**完整性/顺序证明**，不是「事件内容为真」的证明——内容真实性仍由
 * 回执签名、审批记录与外部锚定承担。
 */
import type { ReceiptSignature } from './actionReceipt.ts';

/** Merkle 叶子：单条会话事件。 */
export interface MerkleLeaf {
  /** 事件在流中的下标（0 起）。 */
  readonly index: number;
  /** 叶子哈希（hex）。 */
  readonly hash: string;
}

/**
 * 单条事件的包含证明（RFC 6962 风格：奇数节点直接上提，不做末项复制）。
 *
 * 为什么不做「复制末项」（Bitcoin 风格）：复制会让不同事件数产生相同根，
 * 攻击者可借重复末项构造等价根（CVE-2012-2459 同类问题）。上提 + 叶子/内部域分离
 * 让「事件数」成为根的一部分语义，证书里的 `eventCount` 再显式绑定一次。
 */
export interface MerkleInclusionProof {
  /** 事件下标（0 起）。 */
  readonly index: number;
  /** 事件总数（证明按该树形计算）。 */
  readonly eventCount: number;
  /** 兄弟哈希（自底向上；上提层没有兄弟时为空）。 */
  readonly siblings: readonly string[];
  /** 计算出的根（应与证书根一致）。 */
  readonly root: string;
}

/** 回执链绑定（可选：未启用回执时缺省）。 */
export interface ExecutionCertificateReceiptBinding {
  /** 链身份。 */
  readonly issuerId: string;
  /** 回执条数。 */
  readonly receiptCount: number;
  /** 尾条 payloadHash（使事件流与回执链尾绑定）。 */
  readonly tailHash: string;
}

/** 执行证书（未签名）。 */
export interface ExecutionCertificate {
  /** 格式版本（当前 1）。 */
  readonly version: 1;
  /** 会话 id（事件流必须同属该会话）。 */
  readonly sessionId: string;
  /** 事件条数（与 Merkle 根一起绑定，防「同根不同条数」）。 */
  readonly eventCount: number;
  /** 事件流 Merkle 根（hex）。 */
  readonly eventRoot: string;
  /** 回执链绑定（可选）。 */
  readonly receipt?: ExecutionCertificateReceiptBinding;
  /** 工具面摘要（可选：本次运行暴露的工具定义 JCS 摘要）。 */
  readonly toolSurfaceDigest?: string;
  /** 签发时刻（ISO 8601）。 */
  readonly issuedAt: string;
}

/** 已签名执行证书（对 `JCS(certificate)` 字节签名）。 */
export interface SignedExecutionCertificate {
  readonly certificate: ExecutionCertificate;
  readonly signature: ReceiptSignature;
}

/** 证书复核问题码（机读）。 */
export type ExecutionCertificateProblemCode =
  | 'MALFORMED_CERTIFICATE'
  | 'SESSION_MISMATCH'
  | 'EVENT_COUNT_MISMATCH'
  | 'EVENT_ROOT_MISMATCH'
  | 'RECEIPT_BINDING_MISMATCH'
  | 'SIGNATURE_INVALID'
  | 'UNPROVEN_ORIGIN'
  | 'MERKLE_PROOF_INVALID';

/** 单条复核问题。 */
export interface ExecutionCertificateProblem {
  readonly code: ExecutionCertificateProblemCode;
  readonly detail: string;
}

/** 证书复核结论。 */
export interface ExecutionCertificateVerdict {
  readonly ok: boolean;
  readonly problems: readonly ExecutionCertificateProblem[];
}
