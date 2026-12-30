/** 当前父树的交付结论，独立于隔离树内步骤的执行结果。 */
export interface WorkflowIntegration {
  readonly ok: boolean;
  readonly baseline?: string | undefined;
  readonly revision?: string | undefined;
  readonly applied?: boolean;
  readonly deliverable?: boolean;
  readonly paths?: readonly string[];
  readonly conflicts?: readonly string[];
  readonly patchId?: string;
  readonly reason?: string;
  readonly taskId?: string;
  readonly state: 'unchanged' | 'identical' | 'verified' | 'requires-verification' | 'apply-failed' | 'verification-failed';
  /** 未交付时保留的二进制补丁。相邻的 JSON 只记录状态和版本。 */
  readonly patchPath?: string;
}
