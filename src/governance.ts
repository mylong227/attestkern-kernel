/**
 * 治理子路径（`@omniharness/kernel/governance`，M6.1 通电；M9 接线审计补齐数据面）。
 *
 * 三块能力都对应 README「可审计」的公开声明，且此前只有实现、没有出口：
 *
 *  - `ProvenanceIssuer`：出处出证（覆盖锚点防删头、收证方独立重算、查无依据标 unproven、
 *    无信任根报 signatureChecked:false）——M6.1 通电；
 *  - `JsonlRuntimeTelemetry`：长期运行遥测的 append-only JSONL 哈希链（README 的
 *    「哈希链化遥测」）——M9 接线；
 *  - `PromotionHistoryService` + `HashChainPromotionLedger`：晋升台账与治理台数据面
 *    （README 的「晋升台账可复核」）——M9 接线。
 *
 * 纪律：本子路径只做 re-export，零逻辑；新增导出必须同时有公开路径上的判据
 * （`tests/contract/governanceWiring.test.ts`）。
 */
export { ProvenanceIssuer } from './kernel/governance/provenanceIssuer.ts';
export { PolicySnapshotBuilder } from './kernel/governance/policySnapshotBuilder.ts';
export type { BuildPolicySnapshotInput } from './kernel/governance/policySnapshotBuilder.ts';
export { MemoryGovernance } from './kernel/adapters/memory/memoryGovernance.ts';
export type {
  MemoryAdmission,
  MemoryProvenanceInput,
} from './kernel/adapters/memory/memoryGovernance.ts';
export type {
  MemoryProvenance,
} from './contracts/ports/memory/longTermMemory/memoryFact.ts';
export type {
  PolicyRuleRef,
  PolicySnapshot,
} from './contracts/ports/runtime/policySnapshot.ts';
export { JsonlRuntimeTelemetry } from './kernel/adapters/telemetry/jsonlRuntimeTelemetry.ts';
export type { JsonlRuntimeTelemetryOptions } from './kernel/adapters/telemetry/jsonlRuntimeTelemetry.ts';
export { PromotionHistoryService } from './kernel/governance/promotionHistoryService.ts';
export type {
  PromotionHistoryRow,
  PromotionHistoryView,
  RollbackTarget,
} from './kernel/governance/promotionHistoryService.ts';
export { HashChainPromotionLedger } from './kernel/evolution/hashChainPromotionLedger.ts';
export type {
  HashChainPromotionLedgerOptions,
  LedgerObserver,
} from './kernel/evolution/hashChainPromotionLedger.ts';
export type {
  ProvenanceAsset,
  ProvenanceBuildRequest,
  ProvenanceCertificate,
  ProvenanceIssuerIdentity,
  ProvenanceVerification,
} from './kernel/governance/provenanceIssuer.ts';
