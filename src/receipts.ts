/**
 * 回执 API 子路径（`@omniharness/kernel/receipts`，M5 立信）。
 *
 * 分层口径：顶层公开面（≤60）只放**运行时核心**（ReceiptChain / verifyAuditPack /
 * JoseReceiptSigner / Rfc3161Anchor / payloadHashOf / GENESIS_HASH）与三个核心类型；
 * 完整类型面、jcs 规范化与锚定细节从本子路径取用——与 `./tools`、协议子路径同一纪律：
 * 子路径不承诺兼容。
 */
export { ReceiptChain, payloadHashOf, GENESIS_HASH } from './kernel/receipts/receiptChain.ts';
export type { ReceiptSigner } from './kernel/receipts/receiptChain.ts';
export { jcs, JcsError } from './kernel/receipts/jcs.ts';
export { JoseReceiptSigner } from './kernel/receipts/anchors/joseSigner.ts';
export { Rfc3161Anchor, timeStampRequest } from './kernel/receipts/anchors/rfc3161Anchor.ts';
export { verifyAuditPack } from './kernel/receipts/auditPack.ts';
export type { TrustStore } from './kernel/receipts/auditPack.ts';
export type {
  ActionReceipt,
  ReceiptAnchor,
  ReceiptSignature,
} from './contracts/ports/receipts/actionReceipt.ts';
export type {
  ReceiptPayload,
  ReceiptAction,
} from './contracts/ports/receipts/receiptPayload.ts';
export type {
  ReceiptChainPort,
  ReceiptAppendRequest,
} from './contracts/ports/receipts/receiptChainPort.ts';
export type { AnchorPort } from './contracts/ports/receipts/anchorPort.ts';
export type {
  AuditPack,
  AuditPackExpectation,
  AuditPackVerdict,
  ReceiptProblem,
  ReceiptProblemCode,
  ReceiptVerdict,
} from './contracts/ports/receipts/auditPack.ts';
export type {
  ReceiptChainSummary,
  SignedReceiptSummary,
} from './contracts/ports/receipts/receiptSummary.ts';
export {
  EMPTY_EVENT_ROOT,
  buildEventMerkle,
  eventLeafHash,
  merkleRootOf,
  proveEventInclusion,
  proveLeafInclusion,
  verifyInclusion,
} from './kernel/receipts/eventMerkle.ts';
export {
  buildExecutionCertificate,
  signExecutionCertificate,
  toolSurfaceDigestOf,
  verifyEventInclusion,
  verifyExecutionCertificate,
} from './kernel/receipts/executionCertificate.ts';
export type {
  BuildExecutionCertificateOptions,
  VerifyExecutionCertificateOptions,
} from './kernel/receipts/executionCertificate.ts';
export type {
  ExecutionCertificate,
  ExecutionCertificateProblem,
  ExecutionCertificateProblemCode,
  ExecutionCertificateReceiptBinding,
  ExecutionCertificateVerdict,
  MerkleInclusionProof,
  SignedExecutionCertificate,
} from './contracts/ports/receipts/executionCertificate.ts';
export {
  buildExecutionGraph,
  signExecutionGraph,
  verifyExecutionGraph,
} from './kernel/receipts/executionGraph.ts';
export type {
  BuildExecutionGraphOptions,
  ExecutionGraphRun,
  VerifyExecutionGraphOptions,
} from './kernel/receipts/executionGraph.ts';
export type {
  ExecutionGraph,
  ExecutionGraphEdge,
  ExecutionGraphNode,
  ExecutionGraphProblem,
  ExecutionGraphProblemCode,
  ExecutionGraphVerdict,
  SignedExecutionGraph,
} from './contracts/ports/receipts/executionGraph.ts';
export {
  auditBundleDigest,
  buildAuditBundle,
  signAuditBundle,
  verifyAuditBundle,
} from './kernel/receipts/auditBundle.ts';
export type {
  AuditBundleRun,
  BuildAuditBundleOptions,
  SignedAuditBundle,
  VerifyAuditBundleOptions,
} from './kernel/receipts/auditBundle.ts';
export type {
  AuditBundle,
  AuditBundleProblem,
  AuditBundleProblemCode,
  AuditBundleSession,
  AuditBundleVerdict,
} from './contracts/ports/receipts/auditBundle.ts';
export {
  buildDisclosurePack,
  disclosurePackDigest,
  signDisclosurePack,
  verifyDisclosurePack,
} from './kernel/receipts/disclosurePack.ts';
export type {
  BuildDisclosurePackOptions,
  DisclosurePackRun,
  VerifyDisclosurePackOptions,
} from './kernel/receipts/disclosurePack.ts';
export type {
  DisclosedEvent,
  DisclosurePack,
  DisclosurePackProblem,
  DisclosurePackProblemCode,
  DisclosurePackSession,
  DisclosurePackVerdict,
  SignedDisclosurePack,
} from './contracts/ports/receipts/disclosurePack.ts';
