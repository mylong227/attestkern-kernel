import type { ReviewReport } from '../../tool/review/reviewReport.ts';
import type { ReviewSeverity } from '../../tool/review/reviewSeverity.ts';

/** 只描述送审补丁与结果，独立于测试、会话保存以及工作流终态。 */
export interface ReviewSummary {
  readonly schemaVersion: 1;
  readonly state: 'not-needed' | 'skipped' | 'partial' | 'completed' | 'findings' | 'error' | 'stale';
  readonly coverage: 'complete' | 'partial' | 'unknown';
  readonly required: boolean;
  readonly reason: string;
  readonly revision?: string;
  readonly patchId?: string;
  readonly coverageId?: string;
  readonly reviewer?: ReviewReport['reviewer'];
  readonly severities?: Readonly<Record<ReviewSeverity, number>>;
  readonly findings?: number;
  readonly blocking?: number;
}
