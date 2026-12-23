/**
 * 评测/诊断子路径（`@attestkern/kernel/eval`）。
 *
 * 收录不参与主循环装配、但宿主诊断与离线评测需要的纯逻辑：
 *  - `ModelCapabilityProbe`：对 `ModelPort` 跑受控小请求，产出端点真实能力卡；
 *  - `InjectionMetric` / `InjectionSnapshotAggregator`：离线注入用例的
 *    recall / false-positive / precision 与类别/来源拆分。
 *
 * 两者都只依赖端口与纯工具，不引入新的运行时装配或外部服务。
 *
 * P1-F 检索增强诊断（2026-12）：`ContextualPrefixBuilder` / `RetrievalFusion` /
 * `RetrievalPoisoningGate` / `RetrievalAblation` —— 情境前缀、多路 RRF 融合、
 * 检索期投毒闸门与逐层消融评测，复用既有 BM25/注入扫描/RRF 单一真源。
 */
export { ModelCapabilityProbe } from './kernel/adapters/model/modelCapabilityProbe.ts';
export type {
  ModelCapabilityCard,
  ModelProbeOutcome,
} from './kernel/adapters/model/modelCapabilityProbe.ts';
export { InjectionMetric } from './kernel/eval/injectionMetric.ts';
export { ReliabilityReports } from './kernel/eval/reliabilityReport/reliabilityReports.ts';
export type { ReliabilityInput, ReliabilityInjection, ReliabilityMemory, ReliabilityReport } from './kernel/eval/reliabilityReport.ts';
export type { SignedReliabilityReport } from './kernel/eval/reliabilityReport/signedReliabilityReport.ts';
export { TraceFold } from './kernel/eval/trajectoryScorer/traceFold.ts';
export { TrajectoryRules } from './kernel/eval/trajectoryScorer/trajectoryRules.ts';
export { TraceMatch } from './kernel/eval/trajectoryScorer/traceMatch.ts';
export { TimeHorizonMeter } from './kernel/eval/longTaskCatalog/timeHorizonMeter.ts';
export type { LongTaskSpec } from './kernel/eval/longTaskCatalog/longTaskSpec.ts';
export type { TimeHorizonBucket } from './kernel/eval/longTaskCatalog/timeHorizonBucket.ts';
export type { TimeHorizonReport } from './kernel/eval/longTaskCatalog/timeHorizonReport.ts';
export type { TimeHorizonSample } from './kernel/eval/longTaskCatalog/timeHorizonSample.ts';
export type { Trajectory } from './kernel/eval/trajectoryScorer/trajectory.ts';
export type { TrajectoryCall } from './kernel/eval/trajectoryScorer/trajectoryCall.ts';
export type { TrajectoryFinding } from './kernel/eval/trajectoryScorer/trajectoryFinding.ts';
export type { TrajectoryRulesOptions } from './kernel/eval/trajectoryScorer/trajectoryRulesOptions.ts';
export type { TrajectoryVerdict } from './kernel/eval/trajectoryScorer/trajectoryVerdict.ts';
export type { TraceMatchMode } from './kernel/eval/trajectoryScorer/traceMatchMode.ts';
export type { TraceArgsMatchMode } from './kernel/eval/trajectoryScorer/traceArgsMatchMode.ts';
export type { ExpectedCall } from './kernel/eval/trajectoryScorer/expectedCall.ts';
export type { ExpectedTrajectory } from './kernel/eval/trajectoryScorer/expectedTrajectory.ts';
export type { TraceMatchOptions } from './kernel/eval/trajectoryScorer/traceMatchOptions.ts';
export { InjectionSnapshotAggregator } from './kernel/eval/injectionSnapshotAggregator.ts';
export type {
  CaseOutcome,
  CategoryStat,
  InjectionCase,
  SnapshotReport,
  SourceStat,
} from './kernel/eval/injectionSnapshotAggregator.ts';
export { BinomialIntervalEstimator } from './kernel/eval/statistics/binomialIntervalEstimator.ts';
export type { BinomialInterval } from './contracts/ports/eval/binomialInterval.ts';
// 评测 2.0（2026-12）：按指定 k 的无偏估计、配对显著性、FDR 校正与发布门禁。
export { PassAtKEstimator } from './kernel/eval/statistics/passAtKEstimator.ts';
export { PairedSignificanceTest } from './kernel/eval/statistics/pairedSignificanceTest.ts';
export { PairedEffectSizeEstimator } from './kernel/eval/statistics/pairedEffectSizeEstimator.ts';
export { BenjaminiHochberg } from './kernel/eval/statistics/benjaminiHochberg.ts';
export { EvalReleaseGate } from './kernel/eval/statistics/evalReleaseGate.ts';
export { StratifiedBootstrapEstimator } from './kernel/eval/statistics/stratifiedBootstrapEstimator.ts';
export type { PassAtKEstimate } from './contracts/ports/eval/passAtKEstimate.ts';
export type { PairedSignificance } from './contracts/ports/eval/pairedSignificance.ts';
export type { PairedEffectSize } from './contracts/ports/eval/pairedEffectSize.ts';
export type { FdrAdjustment } from './contracts/ports/eval/fdrAdjustment.ts';
export type { EvalGateVerdict } from './contracts/ports/eval/evalGateVerdict.ts';
export type { EvalGateOptions } from './contracts/ports/eval/evalGateOptions.ts';
export type { EvalGateTask } from './contracts/ports/eval/evalGateTask.ts';
export type { EvalGateProvenance } from './contracts/ports/eval/evalGateProvenance.ts';
export type { EvalGateReport } from './contracts/ports/eval/evalGateReport.ts';
export type { EvalGateEvidence } from './contracts/ports/eval/evalGateEvidence.ts';
export type { EvalGateEvidenceCall } from './contracts/ports/eval/evalGateEvidenceCall.ts';
export type { EvalGateEvidenceRules } from './contracts/ports/eval/evalGateEvidenceRules.ts';
export type { EvalGateEvidenceTrajectory } from './contracts/ports/eval/evalGateEvidenceTrajectory.ts';
export type { EvalGateConfidenceIntervals } from './contracts/ports/eval/evalGateConfidenceIntervals.ts';
export type { EvalGateStratum } from './contracts/ports/eval/evalGateStratum.ts';
export type { EvalFailureClass } from './contracts/ports/eval/evalFailureClass.ts';
export type { EvalRecoveryLabel } from './contracts/ports/eval/evalRecoveryLabel.ts';
// 变异锚点门禁（2026-12 P0-C）：守住四不变量测试的可证伪性底线。
export { MutationGate } from './kernel/eval/statistics/mutationGate.ts';
export type { MutationSite } from './contracts/ports/eval/mutationSite.ts';
export type { MutationGateReport } from './contracts/ports/eval/mutationGateReport.ts';
// P1-F 检索增强与投毒防御（2026-12）。
export { ContextualPrefixBuilder } from './foundation/contextualPrefixBuilder.ts';
export { RetrievalFusion } from './kernel/retrieval/retrievalFusion.ts';
export { RetrievalPoisoningGate } from './kernel/util/retrievalPoisoningGate.ts';
export { RetrievalAblation } from './kernel/retrieval/retrievalAblation.ts';
export type { ContextualPrefixOptions } from './contracts/ports/retrieval/contextualPrefixOptions.ts';
export type { GateCandidate } from './contracts/ports/retrieval/gateCandidate.ts';
export type { RetrievalGatePolicy } from './contracts/ports/retrieval/retrievalGatePolicy.ts';
export type { RetrievalGateProblemCode } from './contracts/ports/retrieval/retrievalGateProblemCode.ts';
export type { RetrievalGateVerdict } from './contracts/ports/retrieval/retrievalGateVerdict.ts';
export type { RetrievalAblationCase } from './contracts/ports/retrieval/retrievalAblationCase.ts';
export type { RetrievalAblationLayer } from './contracts/ports/retrieval/retrievalAblationLayer.ts';
export type { RetrievalAblationRow } from './contracts/ports/retrieval/retrievalAblationRow.ts';
export type { RetrievalAblationReport } from './contracts/ports/retrieval/retrievalAblationReport.ts';
// conformance expected-failures 基线守卫（P1-D 内核侧部分）。
export { ConformanceBaselineGuard } from './kernel/eval/conformanceBaselineGuard.ts';
export { ConformanceProjection } from './kernel/eval/conformanceProjection.ts';
// 多模型 k≥5 评测预算准入（P2，触发条件：模型评测凭据与预算获批）。
export { EvalBudgetProfilePolicy } from './kernel/eval/statistics/evalBudgetProfilePolicy.ts';
export type { EvalBudgetProfile } from './contracts/ports/eval/evalBudgetProfile.ts';
export type { EvalBudgetProblemCode } from './contracts/ports/eval/evalBudgetProblemCode.ts';
export type { EvalBudgetRequest } from './contracts/ports/eval/evalBudgetRequest.ts';
export type { EvalBudgetVerdict } from './contracts/ports/eval/evalBudgetVerdict.ts';
export type { ConformanceBaseline } from './contracts/ports/eval/conformanceBaseline.ts';
export type { ConformanceCheck } from './contracts/ports/eval/conformanceCheck.ts';
export type { ConformanceObservation } from './contracts/ports/eval/conformanceObservation.ts';
export type { ConformanceProblemCode } from './contracts/ports/eval/conformanceProblemCode.ts';
export type { ConformanceReport } from './contracts/ports/eval/conformanceReport.ts';
