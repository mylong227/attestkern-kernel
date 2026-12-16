import type { EvalGateOptions } from './evalGateOptions.ts';
import type { EvalGateProvenance } from './evalGateProvenance.ts';
import type { EvalGateTask } from './evalGateTask.ts';

/** 版本化评测发布报告（v2）：统计样本 + 可复现与 held-out 元数据。 */
export interface EvalGateReport {
  readonly version: 2;
  readonly tasks: readonly EvalGateTask[];
  readonly options?: EvalGateOptions | undefined;
  readonly provenance: EvalGateProvenance;
}
