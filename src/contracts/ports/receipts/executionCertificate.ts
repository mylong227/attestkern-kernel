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
export type { ExecutionCertificateProblem } from "./executionCertificate/executionCertificateProblem.ts";
export type { ExecutionCertificateProblemCode } from "./executionCertificate/executionCertificateProblemCode.ts";
export type { ExecutionCertificateReceiptBinding } from "./executionCertificate/executionCertificateReceiptBinding.ts";
export type { ExecutionCertificateVerdict } from "./executionCertificate/executionCertificateVerdict.ts";
export type { MerkleInclusionProof } from "./executionCertificate/merkleInclusionProof.ts";
export type { MerkleLeaf } from "./executionCertificate/merkleLeaf.ts";
export type { SignedExecutionCertificate } from "./executionCertificate/signedExecutionCertificate.ts";

import type { ExecutionCertificateReceiptBinding } from "./executionCertificate/executionCertificateReceiptBinding.ts";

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
