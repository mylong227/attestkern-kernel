/**
 * 治理子路径（`@attestkern/kernel/governance`，M6.1 通电；M9 接线审计补齐数据面）。
 *
 * 三块能力都对应 README「可审计」的公开声明，且此前只有实现、没有出口：
 *
 *  - `ProvenanceIssuer`：出处出证（覆盖锚点防删头、收证方独立重算、查无依据标 unproven、
 *    无信任根报 signatureChecked:false）——M6.1 通电；
 *  - `JsonlRuntimeTelemetry`：长期运行遥测的 append-only JSONL 哈希链（README 的
 *    「哈希链化遥测」）——M9 接线；
 *  - `PromotionHistoryService` + `HashChainPromotionLedger`：晋升台账与治理台数据面
 *    （README 的「晋升台账可复核」）——M9 接线。
 *  - `AuthZenFloorPolicy` + `AuthZenRequestGuard`：AuthZEN 1.0 PEP↔PDP 决策端口的
 *    floor 组合器（内置不可覆盖策略 + 外部 OPA/Cedar PDP，出错 fail-closed，
 *    支持 evaluate-only 影子模式）——P1-E 标准策略决策端口。
 *
 * 纪律：本子路径只做 re-export，零逻辑；新增导出必须同时有公开路径上的判据
 * （`tests/contract/governanceWiring.test.ts`）。
 */
export { ProvenanceIssuer } from './kernel/governance/provenanceIssuer.ts';
export { PolicySnapshotBuilder } from './kernel/governance/policySnapshotBuilder.ts';
export type { OrganizationPolicyReference } from './contracts/ports/security/authzen/organizationPolicyReference.ts';
export type { BuildPolicySnapshotInput } from './kernel/governance/policySnapshotBuilder.ts';
export { MemoryGovernance, type MemoryAdmission, type MemoryProvenanceInput } from './kernel/context/api/memory.ts';
export type {
  MemoryProvenance,
} from './contracts/ports/memory/longTermMemory/memoryFact.ts';
export type {
  PolicyRuleRef,
  PolicySnapshot,
} from './contracts/ports/runtime/policySnapshot.ts';
export { JsonlRuntimeTelemetry } from './kernel/governance/telemetry/jsonlRuntimeTelemetry.ts';
export type { JsonlRuntimeTelemetryOptions } from './kernel/governance/telemetry/jsonlRuntimeTelemetry.ts';
export { PromotionHistoryService } from './kernel/governance/promotionHistoryService.ts';
export type {
  PromotionHistoryRow,
  PromotionHistoryView,
  RollbackTarget,
} from './kernel/governance/promotionHistoryService.ts';
export { HashChainPromotionLedger } from './kernel/governance/hashChainPromotionLedger.ts';
export type {
  HashChainPromotionLedgerOptions,
  LedgerObserver,
} from './kernel/governance/hashChainPromotionLedger.ts';
export type {
  ProvenanceAsset,
  ProvenanceBuildRequest,
  ProvenanceCertificate,
  ProvenanceIssuerIdentity,
  ProvenanceVerification,
} from './kernel/governance/provenanceIssuer.ts';

// P1-E：AuthZEN 决策端口的 floor 组合器与请求守卫（types 供宿主实现外部 PDP 使用）。
export { AuthZenFloorPolicy, AuthZenRequestGuard } from './kernel/security/api/authorization.ts';
export { ExternalPdpResultNormalizer, AuthZenFactsProjector } from './kernel/security/api/policyMapping.ts';
export type { ExternalPdpResult } from './contracts/ports/security/authzen/externalPdpResult.ts';
export type { PolicyMappingAudit } from './contracts/ports/security/authzen/policyMappingAudit.ts';
// P1-E Wasm 内嵌形态：宿主注入签名策略包，内核可证伪验签/钉住/隔离执行/fail-closed。
export { WasmPolicyEvaluator } from './kernel/governance/wasmPolicyEvaluator.ts';
export type { WasmRunnerPort } from './contracts/ports/security/authzen/wasmRunnerPort.ts';
export type { WasmPolicyBundle } from './contracts/ports/security/authzen/wasmPolicyBundle.ts';
export type {
  AuthZenActor, AuthZenAction, AuthZenResource, AuthZenContext, AuthZenRequest, AuthZenDecision,
  AuthZenEvaluationStatus, AuthZenDecisionResponse, AuthZenDecisionPort, AuthZenFloorMode,
  AuthZenFloorOptions, AuthZenVerdict, AuthZenPolicyConfig, AuthZenPolicyEvaluator,
} from './contracts/ports/security/authzen/policy.ts';
