import type { PairedSignificance } from './pairedSignificance.ts';
import type { PairedEffectSize } from './pairedEffectSize.ts';
import type { EvalFailureClass } from './evalFailureClass.ts';
import type { EvalRecoveryLabel } from './evalRecoveryLabel.ts';
import type { EvalGateStratum } from './evalGateStratum.ts';
import type { EvalGateConfidenceIntervals } from './evalGateConfidenceIntervals.ts';

/** 评测发布门禁结论：把可靠性与显著性收敛为单一放行判定。 */
export interface EvalGateVerdict {
  /** pass / conditional / fail / inconclusive 四档（对齐 migration policy）。 */
  readonly verdict: 'pass' | 'conditional' | 'fail' | 'inconclusive';
  /** 放行原因（机读短码）。 */
  readonly reasons: readonly string[];
  /** 候选 pass^k。 */
  readonly candidatePassPowK: number;
  /** 基线 pass^k。 */
  readonly baselinePassPowK: number;
  /** 候选 pass@k。 */
  readonly candidatePassAtK: number;
  /** 基线 pass@k。 */
  readonly baselinePassAtK: number;
  /** 配对显著性结论（精确符号检验，主判据）。 */
  readonly significance: PairedSignificance;
  /** 配对 Wilcoxon 符号秩检验（并列证据：差异幅度也进入判定证据链）。 */
  readonly wilcoxon: PairedSignificance;
  /** 配对效应量（Cohen's dz / Cliff's delta + 配对 t + 95% 区间）：幅度证据。 */
  readonly effectSize: PairedEffectSize;
  /** 95% 分层 bootstrap 置信区间（含效应量差）。 */
  readonly confidenceIntervals: EvalGateConfidenceIntervals;
  /** 按层配对检验 + Benjamini-Hochberg FDR 校正。 */
  readonly strata: readonly EvalGateStratum[];
  /** 固定失败分类计数（候选失败按任务计数）。 */
  readonly failureTaxonomy: Readonly<Record<EvalFailureClass, number>>;
  /** 恢复标签计数（候选失败按任务计数）。 */
  readonly recoveryLabels: Readonly<Record<EvalRecoveryLabel, number>>;
}
