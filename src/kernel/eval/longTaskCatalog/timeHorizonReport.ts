/** 全量时间窗报告（R5）。 */
import type { TimeHorizonBucket } from './timeHorizonBucket.ts';

/** 全量时间窗报告（按难度分档 + 全量）。 */
export interface TimeHorizonReport {
  readonly overall: TimeHorizonBucket;
  readonly byTier: Readonly<Record<'L1' | 'L2' | 'L3', TimeHorizonBucket>>;
}
