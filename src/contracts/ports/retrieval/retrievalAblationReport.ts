import type { RetrievalAblationRow } from './retrievalAblationRow.ts';

/** 逐层消融报告：逐层指标 + 层数（机读判据）。 */
export interface RetrievalAblationReport {
  readonly k: number;
  readonly rows: readonly RetrievalAblationRow[];
}
