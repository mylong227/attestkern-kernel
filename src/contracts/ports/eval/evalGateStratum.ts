import type { PairedSignificance } from './pairedSignificance.ts';

/** 单个评测层（stratum）的配对结论与 BH 校正后 q 值。 */
export interface EvalGateStratum {
  readonly stratum: string;
  readonly taskCount: number;
  readonly baselinePassAtK: number;
  readonly candidatePassAtK: number;
  readonly baselinePassPowK: number;
  readonly candidatePassPowK: number;
  readonly significance: PairedSignificance;
  readonly qValue: number;
}
