/**
 * 评测/诊断子路径（`@attestkern/kernel/eval`）。
 *
 * 收录不参与主循环装配、但宿主诊断与离线评测需要的纯逻辑：
 *  - `ModelCapabilityProbe`：对 `ModelPort` 跑受控小请求，产出端点真实能力卡；
 *  - `InjectionMetric` / `InjectionSnapshotAggregator`：离线注入用例的
 *    recall / false-positive / precision 与类别/来源拆分。
 *
 * 两者都只依赖端口与纯工具，不引入新的运行时装配或外部服务。
 */
export { ModelCapabilityProbe } from './kernel/adapters/model/modelCapabilityProbe.ts';
export type {
  ModelCapabilityCard,
  ModelProbeOutcome,
} from './kernel/adapters/model/modelCapabilityProbe.ts';
export { InjectionMetric } from './kernel/eval/injectionMetric.ts';
export { ReliabilityReports } from './kernel/eval/reliabilityReport.ts';
export type {
  ReliabilityInput,
  ReliabilityInjection,
  ReliabilityMemory,
  ReliabilityReport,
  SignedReliabilityReport,
} from './kernel/eval/reliabilityReport.ts';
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
