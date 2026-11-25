
/** 审查输入。 */
export interface ReviewRequest {
  /** 本回合 diff（unified diff 或文件变更摘要）。 */
  readonly diff: string;
  /** 任务目标。 */
  readonly goal: string;
  /** 相关测试结果（可选）。 */
  readonly tests?: string | undefined;
}
