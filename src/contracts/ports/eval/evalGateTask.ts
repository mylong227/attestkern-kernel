import type { EvalFailureClass } from './evalFailureClass.ts';
import type { EvalRecoveryLabel } from './evalRecoveryLabel.ts';

/** 一个任务的基线与候选重复试验结果（每项为 0/1）。 */
export interface EvalGateTask {
  readonly baseline: readonly number[];
  readonly candidate: readonly number[];
  /** 分层键（可选；缺省全部进入 `all` 层）。 */
  readonly stratum?: string | undefined;
  /** 失败分类（可选；候选有失败时计数，缺省计入 unknown）。 */
  readonly failureClass?: EvalFailureClass | undefined;
  /** 恢复标签（可选；候选有失败时计数，缺省 no-retry）。 */
  readonly recoveryLabel?: EvalRecoveryLabel | undefined;
}
