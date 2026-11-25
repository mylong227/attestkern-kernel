/**
 * 回执 API 子路径（`@omniharness/kernel/receipts`，M5 立信）。
 *
 * 分层口径：顶层公开面（≤60）只放**运行时核心**（ReceiptChain / AuditPacks /
 * JoseReceiptSigner / Rfc3161Anchor）与核心类型；完整类型面、jcs 规范化、
 * 审计链领域类（EventMerkle / ExecutionCertificates / ExecutionGraphs /
 * AuditBundles / DisclosurePacks / EnvelopeSignature）与锚定细节从本子路径取用
 * ——与 `./tools`、协议子路径同一纪律：子路径不承诺兼容。
 */
export { ReceiptChain } from './kernel/receipts/receiptChain.ts';
export type { ReceiptSigner } from './kernel/receipts/receiptChain.ts';
export { AatExporter } from './kernel/receipts/aatExporter.ts';
export { ConformalAatVerifier } from './kernel/receipts/conformalAatVerifier.ts';
export type {
  ConformalAatProblem,
  ConformalAatProblemCode,
  ConformalAatVerdict,
} from './contracts/ports/receipts/conformalAat.ts';
export { AuditRecorder, AuditChainError } from './kernel/receipts/auditRecorder.ts';
export {
  AuthorizationLedger,
  AuthorizationLedgerError,
} from './kernel/receipts/authorizationLedger.ts';
export type { AuthorizationIssueRequest } from './kernel/receipts/authorizationLedger.ts';
export { DelegationChain } from './kernel/security/delegationChain.ts';
export { DelegationTrustRegistry } from './kernel/security/delegationTrustRegistry.ts';
export type {
  AttenuateDelegationInput,
  IssueRootDelegationInput,
} from './kernel/security/delegationChain.ts';
export type {
  DelegationAuthority,
  DelegationProblem,
  DelegationProblemCode,
  DelegationRevocationPort,
  DelegationSignature,
  DelegationToken,
  DelegationTrustStore,
  DelegationUsage,
  DelegationVerdict,
  DelegationVerifierPort,
} from './contracts/ports/runtime/delegation.ts';
export type {
  AuthorizationProblemCode,
  AuthorizationToken,
  AuthorizationVerdict,
} from './contracts/ports/receipts/authorizationToken.ts';
export { ContextTaint } from './kernel/security/contextTaint.ts';
export { TaintAttestationBuilder } from './kernel/security/taintAttestationBuilder.ts';
export type {
  TaintAttestation,
  TaintLevel,
  TaintProblem,
  TaintProblemCode,
  TaintSignature,
  TaintVerdict,
  ToolEffectClass,
  StepUpReceipt,
} from './contracts/ports/security/contextTaint.ts';
export type { BuildTaintAttestationInput } from './kernel/security/taintAttestationBuilder.ts';
export type {
  AatActionType,
  AatOutcome,
  AatProblem,
  AatProblemCode,
  AatRecord,
  AatRecordPhase,
  AatReliabilitySummary,
  AatSignature,
  AatTrustLevel,
  AatVerdict,
  BuildAatOptions,
  BuildAatResult,
} from './contracts/ports/receipts/aat.ts';
export type {
  AuditApprovalRecord,
  AuditCalibrationSnapshotRecord,
  AuditContextTaintRecord,
  AuditDecisionRecord,
  AuditDecisionResult,
  AuditDelegationRecord,
  AuditEventPayload,
  AuditEventSink,
  AuditHeartbeatRecord,
  AuditPolicySnapshotRecord,
  AuditRecord,
  AuditRecordKind,
  AuditTombstoneRecord,
  ConformalDecisionRecord,
} from './contracts/ports/receipts/auditRecord.ts';
export type { CalibrationUnit } from './contracts/ports/security/calibrationUnit.ts';
export type {
  RiskFeatures,
  ToolIntentKind,
  ToolIntentRisk,
} from './contracts/ports/security/toolIntent.ts';
export type {
  CalibrationUnitsByClass,
  CalibrationUnitsDeltaEvidence,
  CalibrationUnitsEvidence,
  CalibrationUnitsFullEvidence,
} from './contracts/ports/receipts/calibrationUnits.ts';
export type {
  ConformalDecisionEvidence,
  ConformalEvidenceSource,
} from './contracts/ports/security/conformalEvidence.ts';
export { Jcs, JcsError } from './kernel/receipts/jcs.ts';
export { JoseReceiptSigner } from './kernel/receipts/anchors/joseSigner.ts';
export { Rfc3161Anchor } from './kernel/receipts/anchors/rfc3161Anchor.ts';
export { Rfc3161Verifier } from './kernel/receipts/anchors/rfc3161Verifier.ts';
export { Rfc3161Revocation } from './kernel/receipts/anchors/rfc3161Revocation.ts';
export { ReceiptPolicy } from './kernel/receipts/receiptPolicy.ts';
export type {
  ReceiptPolicyOptions,
  ReceiptWitnessQuorum,
} from './kernel/receipts/receiptPolicy.ts';
export type {
  Rfc3161RevocationEvidence,
  Rfc3161RevocationInput,
  Rfc3161RevocationVerdict,
} from './kernel/receipts/anchors/rfc3161Revocation.ts';
export { Rfc3161CertificateChain } from './kernel/receipts/anchors/rfc3161CertificateChain.ts';
export type {
  Rfc3161ChainInput,
  Rfc3161ChainVerdict,
} from './kernel/receipts/anchors/rfc3161CertificateChain.ts';
export type {
  Rfc3161Problem,
  Rfc3161ProblemCode,
  Rfc3161TrustInput,
  Rfc3161Verdict,
  Rfc3161VerdictStatus,
  Rfc3161VerifyOptions,
} from './kernel/receipts/anchors/rfc3161Verifier.ts';
export { AuditPacks } from './kernel/receipts/auditPack.ts';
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
export { EventMerkle } from './kernel/receipts/eventMerkle.ts';
export {
  ExecutionCertificates,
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
export { ExecutionGraphs } from './kernel/receipts/executionGraph.ts';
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
export { AuditBundles } from './kernel/receipts/auditBundle.ts';
export type {
  AuditBundleRun,
  BuildAuditBundleOptions,
  VerifyAuditBundleOptions,
} from './kernel/receipts/auditBundle.ts';
export type {
  AuditBundle,
  AuditBundleProblem,
  AuditBundleProblemCode,
  AuditBundleSession,
  AuditBundleVerdict,
} from './contracts/ports/receipts/auditBundle.ts';
export { DisclosurePacks } from './kernel/receipts/disclosurePack.ts';
export type {
  BuildDisclosurePackOptions,
  DisclosurePackRun,
  VerifyDisclosurePackOptions,
} from './kernel/receipts/disclosurePack.ts';
export type {
  DisclosedEvent,
  DisclosedReceipt,
  DisclosurePack,
  DisclosurePackProblem,
  DisclosurePackProblemCode,
  DisclosurePackSession,
  DisclosurePackVerdict,
  SignedDisclosurePack,
} from './contracts/ports/receipts/disclosurePack.ts';
export { EnvelopeSignature } from './kernel/receipts/envelopeSignature.ts';
export type { SignedAuditBundle } from './contracts/ports/receipts/auditBundle.ts';
export { AuditDeliveries } from './kernel/receipts/auditDelivery.ts';
export type {
  AuditDeliveryArtifact,
  AuditDeliveryDecodeOptions,
  AuditDeliveryManifest,
  AuditDeliveryOptions,
  AuditDeliveryPart,
  AuditDeliveryPayload,
} from './kernel/receipts/auditDelivery.ts';
export { Shape } from './kernel/util/shapeGuard.ts';
