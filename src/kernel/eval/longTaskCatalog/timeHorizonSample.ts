/** 时间窗计量的样本输入（R5）。 */
import type { LongTaskSpec } from './longTaskSpec.ts';

/** 单个样本：任务与是否成功。 */
export interface TimeHorizonSample {
  readonly spec: LongTaskSpec;
  readonly success: boolean;
}
