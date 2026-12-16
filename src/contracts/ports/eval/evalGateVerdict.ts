import type { PairedSignificance } from './pairedSignificance.ts';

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
  /** 配对显著性结论。 */
  readonly significance: PairedSignificance;
}
