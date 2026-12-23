/**
 * 回执 API 子路径（`@attestkern/kernel/receipts`，M5 立信）。
 *
 * 分层口径：顶层公开面（≤60）只放**运行时核心**（ReceiptChain / AuditPacks /
 * JoseReceiptSigner / Rfc3161Anchor）与核心类型；完整类型面、jcs 规范化、
 * 审计链领域类（EventMerkle / ExecutionCertificates / ExecutionGraphs /
 * AuditBundles / DisclosurePacks / EnvelopeSignature）与锚定细节从本子路径取用
 * ——与 `./tools`、协议子路径同一纪律：子路径不承诺兼容。
 */
export { ReceiptChain, type ReceiptSigner } from './kernel/receipts/receiptChain.ts';
export { AuditLog } from './kernel/receipts/auditLog.ts';
export type { AuditChainReport } from './contracts/ports/server/auditChainReport.ts';
export type { AuditLogOptions } from './contracts/ports/server/auditLogOptions.ts';
export { AatExporter } from './kernel/receipts/aatExporter.ts';
export { ConformalAatVerifier } from './kernel/receipts/conformalAatVerifier.ts';
export type { ConformalAatProblem } from './contracts/ports/receipts/conformalAat/conformalAatProblem.ts';
export type { ConformalAatProblemCode } from './contracts/ports/receipts/conformalAat/conformalAatProblemCode.ts';
export type { ConformalAatVerdict } from './contracts/ports/receipts/conformalAat/conformalAatVerdict.ts';
export { AuditRecorder, AuditChainError } from './kernel/receipts/auditRecorder.ts';
export { AuthorizationLedger, AuthorizationLedgerError,
  type AuthorizationIssueRequest } from './kernel/receipts/authorizationLedger.ts';
export { Ed25519AgentIdentity } from './kernel/adapters/identity/ed25519AgentIdentity.ts';
export { DelegationChain } from './kernel/security/delegationChain.ts';
export { DelegationTrustRegistry } from './kernel/security/delegationTrustRegistry.ts';
export type { AttenuateDelegationInput, IssueRootDelegationInput } from './kernel/security/delegationChain.ts';
export type { DelegationAuthority } from './contracts/ports/runtime/delegation/delegationAuthority.ts';
export type { DelegationProblem } from './contracts/ports/runtime/delegation/delegationProblem.ts';
export type { DelegationProblemCode } from './contracts/ports/runtime/delegation/delegationProblemCode.ts';
export type { DelegationRevocationPort } from './contracts/ports/runtime/delegation/delegationRevocationPort.ts';
export type { DelegationSignature } from './contracts/ports/runtime/delegation/delegationSignature.ts';
export type { DelegationToken } from './contracts/ports/runtime/delegation/delegationToken.ts';
export type { DelegationTrustStore } from './contracts/ports/runtime/delegation/delegationTrustStore.ts';
export type { DelegationUsage } from './contracts/ports/runtime/delegation/delegationUsage.ts';
export type { DelegationVerdict } from './contracts/ports/runtime/delegation/delegationVerdict.ts';
export type { DelegationVerifierPort } from './contracts/ports/runtime/delegation/delegationVerifierPort.ts';
export type { AuthorizationProblemCode, AuthorizationToken,
  AuthorizationVerdict } from './contracts/ports/receipts/authorizationToken.ts';
export { ContextTaint } from './kernel/security/contextTaint/contextTaint.ts';
export { TaintAttestationBuilder } from './kernel/security/taintAttestationBuilder.ts';
export type { TaintAttestation } from './contracts/ports/security/contextTaint/taintAttestation.ts';
export type { TaintLevel } from './contracts/ports/security/contextTaint/taintLevel.ts';
export type { TaintProblem } from './contracts/ports/security/contextTaint/taintProblem.ts';
export type { TaintProblemCode } from './contracts/ports/security/contextTaint/taintProblemCode.ts';
export type { TaintSignature } from './contracts/ports/security/contextTaint/taintSignature.ts';
export type { TaintVerdict } from './contracts/ports/security/contextTaint/taintVerdict.ts';
export type { ToolEffectClass } from './contracts/ports/security/contextTaint/toolEffectClass.ts';
export type { StepUpReceipt } from './contracts/ports/security/contextTaint/stepUpReceipt.ts';
export type { BuildTaintAttestationInput } from './kernel/security/taintAttestationBuilder.ts';
export type { AatActionType } from './contracts/ports/receipts/aat/aatActionType.ts';
export type { AatOutcome } from './contracts/ports/receipts/aat/aatOutcome.ts';
export type { AatProblem } from './contracts/ports/receipts/aat/aatProblem.ts';
export type { AatProblemCode } from './contracts/ports/receipts/aat/aatProblemCode.ts';
export type { AatRecord } from './contracts/ports/receipts/aat/aatRecord.ts';
export type { AatRecordPhase } from './contracts/ports/receipts/aat/aatRecordPhase.ts';
export type { AatReliabilitySummary } from './contracts/ports/receipts/aat/aatReliabilitySummary.ts';
export type { AatSignature } from './contracts/ports/receipts/aat/aatSignature.ts';
export type { AatTrustLevel } from './contracts/ports/receipts/aat/aatTrustLevel.ts';
export type { AatVerdict } from './contracts/ports/receipts/aat/aatVerdict.ts';
export type { BuildAatOptions } from './contracts/ports/receipts/aat/buildAatOptions.ts';
export type { BuildAatResult } from './contracts/ports/receipts/aat/buildAatResult.ts';
export type { AuditApprovalRecord, AuditCalibrationSnapshotRecord, AuditContextTaintRecord, AuditDecisionRecord, AuditDecisionResult, AuditDelegationRecord, AuditHeartbeatRecord, AuditPolicySnapshotRecord, AuditRecord, AuditRecordKind, AuditTombstoneRecord, ConformalDecisionRecord } from './contracts/ports/receipts/auditRecord.ts';
export type { AuditEventPayload } from './contracts/ports/receipts/auditRecord/auditEventPayload.ts';
export type { AuditEventSink } from './contracts/ports/receipts/auditRecord/auditEventSink.ts';
export type { CalibrationUnit } from './contracts/ports/security/calibrationUnit.ts';
export type { RiskFeatures, ToolIntentKind, ToolIntentRisk } from './contracts/ports/security/toolIntent.ts';
export type { CalibrationUnitsByClass } from './contracts/ports/receipts/calibrationUnits/calibrationUnitsByClass.ts';
export type { CalibrationUnitsDeltaEvidence } from './contracts/ports/receipts/calibrationUnits/calibrationUnitsDeltaEvidence.ts';
export type { CalibrationUnitsEvidence } from './contracts/ports/receipts/calibrationUnits/calibrationUnitsEvidence.ts';
export type { CalibrationUnitsFullEvidence } from './contracts/ports/receipts/calibrationUnits/calibrationUnitsFullEvidence.ts';
export type { ConformalDecisionEvidence } from './contracts/ports/security/conformalEvidence/conformalDecisionEvidence.ts';
export type { ConformalEvidenceSource } from './contracts/ports/security/conformalEvidence/conformalEvidenceSource.ts';
export { Jcs, JcsError } from './kernel/receipts/jcs.ts';
export { JoseReceiptSigner } from './kernel/receipts/anchors/joseSigner/joseReceiptSigner.ts';
export { Rfc3161Anchor } from './kernel/receipts/anchors/rfc3161Anchor.ts';
export { Rfc3161Verifier } from './kernel/receipts/anchors/rfc3161Verifier.ts';
export { Rfc3161Revocation } from './kernel/receipts/anchors/rfc3161Revocation.ts';
export { ReceiptPolicy, type ReceiptPolicyOptions,
  type ReceiptWitnessQuorum } from './kernel/receipts/receiptPolicy.ts';
export type { Rfc3161RevocationEvidence, Rfc3161RevocationInput,
  Rfc3161RevocationVerdict } from './kernel/receipts/anchors/rfc3161Revocation.ts';
export { Rfc3161CertificateChain, type Rfc3161ChainInput,
  type Rfc3161ChainVerdict } from './kernel/receipts/anchors/rfc3161CertificateChain.ts';
export type { Rfc3161Problem, Rfc3161ProblemCode, Rfc3161TrustInput, Rfc3161Verdict, Rfc3161VerdictStatus,
  Rfc3161VerifyOptions } from './kernel/receipts/anchors/rfc3161Verifier.ts';
export { AuditPacks } from './kernel/receipts/auditPack/auditPacks.ts';
// 阶段3步骤3.2-d：验证工作流实例服务与读取端口显式导出（core 只经端口取用，不 import 实现）。
export { AuditPackVerifier } from './kernel/receipts/auditPack/auditPackVerifier.ts';
export type { ArtifactReader } from './contracts/ports/receipts/artifactReader.ts';
export type { TrustStore } from './kernel/receipts/auditPack/trustStore.ts';
export type { ActionReceipt, ReceiptAnchor, ReceiptSignature } from './contracts/ports/receipts/actionReceipt.ts';
export type { ReceiptPayload, ReceiptAction } from './contracts/ports/receipts/receiptPayload.ts';
export type { ReceiptChainPort, ReceiptAppendRequest } from './contracts/ports/receipts/receiptChainPort.ts';
export type { AnchorPort } from './contracts/ports/receipts/anchorPort.ts';
export type { AuditPack, AuditPackExpectation, AuditPackVerdict, ReceiptProblem, ReceiptProblemCode,
  ReceiptVerdict } from './contracts/ports/receipts/auditPack.ts';
export type { ReceiptChainSummary } from './contracts/ports/receipts/receiptSummary/receiptChainSummary.ts';
export type { SignedReceiptSummary } from './contracts/ports/receipts/receiptSummary/signedReceiptSummary.ts';
export { EventMerkle } from './kernel/receipts/eventMerkle.ts';
export { ExecutionCertificates } from './kernel/receipts/executionCertificate/executionCertificates.ts';
export type { BuildExecutionCertificateOptions } from './kernel/receipts/executionCertificate/buildExecutionCertificateOptions.ts';
export type { VerifyExecutionCertificateOptions } from './kernel/receipts/executionCertificate/verifyExecutionCertificateOptions.ts';
export type { ExecutionCertificate, ExecutionCertificateProblem, ExecutionCertificateProblemCode, ExecutionCertificateReceiptBinding, ExecutionCertificateVerdict, MerkleInclusionProof } from './contracts/ports/receipts/executionCertificate.ts';
export type { SignedExecutionCertificate } from './contracts/ports/receipts/executionCertificate/signedExecutionCertificate.ts';
export { ExecutionGraphs } from './kernel/receipts/executionGraph/executionGraphs.ts';
export type { BuildExecutionGraphOptions } from './kernel/receipts/executionGraph/buildExecutionGraphOptions.ts';
export type { ExecutionGraphRun } from './kernel/receipts/executionGraph/executionGraphRun.ts';
export type { VerifyExecutionGraphOptions } from './kernel/receipts/executionGraph/verifyExecutionGraphOptions.ts';
export type { ExecutionGraph, ExecutionGraphEdge, ExecutionGraphNode, ExecutionGraphProblem, ExecutionGraphProblemCode, ExecutionGraphVerdict } from './contracts/ports/receipts/executionGraph.ts';
export type { SignedExecutionGraph } from './contracts/ports/receipts/executionGraph/signedExecutionGraph.ts';
export { AuditBundles } from './kernel/receipts/auditBundle/auditBundles.ts';
export type { AuditBundleRun } from './kernel/receipts/auditBundle/auditBundleRun.ts';
export type { BuildAuditBundleOptions } from './kernel/receipts/auditBundle/buildAuditBundleOptions.ts';
export type { VerifyAuditBundleOptions } from './kernel/receipts/auditBundle/verifyAuditBundleOptions.ts';
export type { AuditBundle, AuditBundleProblem, AuditBundleProblemCode, AuditBundleSession,
  AuditBundleVerdict } from './contracts/ports/receipts/auditBundle.ts';
export { DisclosurePacks } from './kernel/receipts/disclosurePack/disclosurePacks.ts';
export { SelectiveReceiptProofs } from './kernel/receipts/selectiveReceiptProofs.ts';
export type { BuildDisclosurePackOptions } from './kernel/receipts/disclosurePack/buildDisclosurePackOptions.ts';
export type { DisclosurePackRun } from './kernel/receipts/disclosurePack/disclosurePackRun.ts';
export type { VerifyDisclosurePackOptions } from './kernel/receipts/disclosurePack/verifyDisclosurePackOptions.ts';
export type { DisclosedEvent, DisclosedReceipt, DisclosurePack, DisclosurePackProblem, DisclosurePackProblemCode, DisclosurePackSession, DisclosurePackVerdict } from './contracts/ports/receipts/disclosurePack.ts';
export type { SignedDisclosurePack } from './contracts/ports/receipts/disclosurePack/signedDisclosurePack.ts';
export { EnvelopeSignature } from './kernel/receipts/envelopeSignature.ts';
export type { SignedAuditBundle } from './contracts/ports/receipts/auditBundle/signedAuditBundle.ts';
export { AuditDeliveries } from './kernel/receipts/auditDelivery/auditDeliveries.ts';
export type { AuditDeliveryArtifact } from './kernel/receipts/auditDelivery/auditDeliveryArtifact.ts';
export type { AuditDeliveryDecodeOptions } from './kernel/receipts/auditDelivery/auditDeliveryDecodeOptions.ts';
export type { AuditDeliveryManifest } from './kernel/receipts/auditDelivery/auditDeliveryManifest.ts';
export type { AuditDeliveryOptions } from './kernel/receipts/auditDelivery/auditDeliveryOptions.ts';
export type { AuditDeliveryPart } from './kernel/receipts/auditDelivery/auditDeliveryPart.ts';
export type { AuditDeliveryPayload } from './kernel/receipts/auditDelivery/auditDeliveryPayload.ts';
export { Shape } from './kernel/util/shapeGuard/shape.ts';
export { HmacWitness } from './kernel/receipts/witness/hmacWitness.ts';
export { WitnessQuorumVerifier } from './kernel/receipts/witness/witnessQuorumVerifier.ts';
export type { WitnessPort } from './contracts/ports/receipts/witnessPort.ts';
export type { WitnessAttestation } from './contracts/ports/receipts/witnessAttestation.ts';
export type { WitnessVerdict } from './contracts/ports/receipts/witnessVerdict.ts';
export type { ReceiptTrustTier } from './contracts/ports/receipts/receiptTrustTier.ts';
// 证据信封与离线验证（2026-12 P0-A）：in-toto/DSSE + fail-closed 离线复核 + witness 阈值。
export { EvidenceEnvelopeBuilder } from './kernel/receipts/evidence/evidenceEnvelopeBuilder.ts';
export { EvidenceVerifier } from './kernel/receipts/evidence/evidenceVerifier.ts';
export { EvidenceAnchoring } from './kernel/receipts/evidence/evidenceAnchoring.ts';
export { AuditEvidenceComposer } from './kernel/receipts/evidence/auditEvidenceComposer.ts';
export { WitnessThreshold } from './kernel/receipts/witness/witnessThreshold.ts';
export { InTotoStatements } from './kernel/receipts/evidence/inTotoStatements.ts';
export type { EvidenceEnvelope } from './contracts/ports/receipts/evidenceEnvelope.ts';
export type { EvidenceAnchor } from './contracts/ports/receipts/evidenceAnchor.ts';
export type { EvidencePolicy } from './contracts/ports/receipts/evidencePolicy.ts';
export type { EvidenceVerdict } from './contracts/ports/receipts/evidenceVerdict.ts';
export type { EvidenceSealInput } from './contracts/ports/receipts/evidenceSealInput.ts';
export type { InTotoDigest } from './contracts/ports/receipts/inTotoDigest.ts';
export type { InTotoSubject } from './contracts/ports/receipts/inTotoSubject.ts';
export type { InTotoStatement } from './contracts/ports/receipts/inTotoStatement.ts';
export type { WitnessQuorumOptions } from './contracts/ports/receipts/witnessQuorumOptions.ts';
export type { EvidenceSignerPort } from './contracts/ports/receipts/evidenceSignerPort.ts';
export type { EvidenceSigningRequest } from './contracts/ports/receipts/evidenceSigningRequest.ts';
export type { EvidenceAnchorReceipt } from './contracts/ports/receipts/evidenceAnchorReceipt.ts';
export type { TransparencyAnchorPort } from './contracts/ports/receipts/transparencyAnchorPort.ts';
export { TransparencyCheckpointRecorder } from './kernel/receipts/evidence/transparencyCheckpointRecorder.ts';
export { SigstoreBundleVerifier } from './kernel/receipts/evidence/sigstoreBundleVerifier.ts';
export { TufTrustRootResolver } from './kernel/receipts/evidence/tufTrustRootResolver.ts';
export { TufPinnedBundleVerifier } from './kernel/receipts/evidence/tufPinnedBundleVerifier.ts';
export type { TufTrustRoot } from './contracts/ports/receipts/tufTrustRoot.ts';
export type { SigstoreBundlePolicy } from './contracts/ports/receipts/sigstoreBundlePolicy.ts';
export type { SigstoreBundleV03 } from './contracts/ports/receipts/sigstoreBundleV03.ts';
export type { SigstoreTlogEntry } from './contracts/ports/receipts/sigstoreTlogEntry.ts';
export type { SigstoreBundleVerdict } from './contracts/ports/receipts/sigstoreBundleVerdict.ts';
export type { SigstoreDsseEnvelope } from './contracts/ports/receipts/sigstoreDsseEnvelope.ts';
export type { RekorV2AnchorOptions } from './contracts/ports/receipts/rekorV2AnchorOptions.ts';
export type { RekorV2Transport } from './contracts/ports/receipts/rekorV2Transport.ts';
export type { EvidenceAnchorBatchResult } from './contracts/ports/receipts/evidenceAnchorBatchResult.ts';
// 默认见证策略档（P2，P0-A 完成后触发）：strict 缺外部锚封顶，balanced 显式标注降级。
export { WitnessProfilePolicy } from './kernel/receipts/witness/witnessProfilePolicy.ts';
export type { WitnessProfile } from './contracts/ports/receipts/witnessProfile.ts';
export type { WitnessProfileRequest } from './contracts/ports/receipts/witnessProfileRequest.ts';
export type { WitnessProfileVerdict } from './contracts/ports/receipts/witnessProfileVerdict.ts';
export type { WitnessProfileProblemCode } from './contracts/ports/receipts/witnessProfileProblemCode.ts';
// 真实 Rekor 只读条目离线复核（P0-A 验收判据第 2 条）：叶/RFC6962 包含证明/校验点/SET 四层 fail-closed。
export { RekorOfflineVerifier } from './kernel/receipts/rekor/rekorOfflineVerifier.ts';
export type { RekorEntry } from './contracts/ports/receipts/rekor/rekorEntry.ts';
export type { RekorVerdict } from './contracts/ports/receipts/rekor/rekorVerdict.ts';
export type { RekorProblemCode } from './contracts/ports/receipts/rekor/rekorProblemCode.ts';
