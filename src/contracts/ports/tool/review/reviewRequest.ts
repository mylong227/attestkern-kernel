import type { ModelInvoker } from '../../model/modelInvoker.ts';
/** 审查输入。 */
export interface ReviewRequest {
  readonly invokeModel?: ModelInvoker | undefined;
  readonly signal?: AbortSignal | undefined;
  /** 本回合 diff（unified diff 或文件变更摘要）。 */
  readonly diff: string;
  /** 任务目标。 */
  readonly goal: string;
  /** 相关测试结果（可选）。 */
  readonly tests?: string | undefined;
}
