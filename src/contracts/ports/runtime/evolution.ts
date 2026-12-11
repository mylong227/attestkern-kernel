/**
 * 进化闭环端口（Evolvix 核心 / P1 首发块）。
 *
 * 把"经验 → 发现(DiscoveryEngine) → 评估(EvolutionGate) → 晋升"串成
 * fail-closed 的进化门禁：任何候选能力都必须过「真实基准评估 + 安全检查」才晋升，
 * 默认拒绝。这是 13_方案代码对账 判定的"决定性短板"——AttestKernel 此前完全没有
 * "把实验产出变成可复用、可评估、可晋升能力"的闭环管线。
 *
 * 本端口无第三方依赖、零运行时负担：DiscoveryEngine 受 discoveryBudget 硬上限约束，
 * EvolutionGate 默认拒绝（fail-closed），晋升动作由调用方注入（如注册进 SkillRegistry）。
 *
 * @beta 属 P1 内核升级子系统，接口仍可能微调。
 *
 * 本文件已退化为桶：接口各自独立成文件于 `./evolution/`，调用点零改动。
 * （GEE Kernel v1 · ADR-0008 新增三契约：信号源 / 候选档案 / 晋升台账。）
 */

export type { Candidate } from './evolution/candidate.ts';
export type { PromotionVerdict } from './evolution/promotionVerdict.ts';
export type { EvolutionGate } from './evolution/evolutionGate.ts';
export type { DiscoveryEngine } from './evolution/discoveryEngine.ts';
export type { EvolutionControllerOptions } from './evolution/evolutionControllerOptions.ts';
export type { EvolutionController } from './evolution/evolutionController.ts';
export type {
  EvolutionSignal,
  EvolutionSignalKind,
  EvolutionSignalSourcePort,
} from './evolution/signalSource.ts';
export type { CandidateArchivePort } from './evolution/candidateArchive/candidateArchivePort.ts';
export type { ArchivedCandidate } from './evolution/candidateArchive/archivedCandidate.ts';
export type { PromotionLedgerPort } from './evolution/promotionLedger/promotionLedgerPort.ts';
export type { PromotionLedgerEntry } from './evolution/promotionLedger/promotionLedgerEntry.ts';
export type { PromotionLedgerAction } from './evolution/promotionLedger/promotionLedgerAction.ts';
export type { PromotionLedgerVerifyReport } from './evolution/promotionLedger/promotionLedgerVerifyReport.ts';
export type { PromotionRecord } from './evolution/promotionLedger/promotionRecord.ts';
export type { SkillRestorePlan } from './evolution/promotionLedger/skillRestorePlan.ts';
export type { RewardVerdict } from './evolution/rewardVerdict.ts';
export type { OperatorPort } from './evolution/operator/operatorPort.ts';
export type { EvolutionContext } from './evolution/operator/evolutionContext.ts';
export type { EvaluatorPort } from './evolution/evaluator/evaluatorPort.ts';
