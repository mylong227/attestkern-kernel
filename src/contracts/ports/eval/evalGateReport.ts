import type { EvalGateEvidence } from './evalGateEvidence.ts';
import type { EvalGateOptions } from './evalGateOptions.ts';
import type { EvalGateProvenance } from './evalGateProvenance.ts';
import type { EvalGateTask } from './evalGateTask.ts';

/** 版本化评测发布报告（v2）：统计样本 + 可复现元数据 + 可阻断发布的运行证据。 */
export interface EvalGateReport {
  readonly version: 2;
  readonly tasks: readonly EvalGateTask[];
  readonly options?: EvalGateOptions | undefined;
  readonly provenance: EvalGateProvenance;
  /** 失败分类与轨迹评分证据；缺段即 fail-closed，不做"缺省放行"。 */
  readonly evidence?: EvalGateEvidence | undefined;
}
