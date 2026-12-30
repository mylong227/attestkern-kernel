/** 当前父树的交付结论，独立于隔离树内步骤的执行结果。 */
export interface WorkflowIntegration {
  readonly ok: boolean;
  readonly baseline?: string;
  readonly revision?: string;
  readonly state: 'unchanged' | 'identical' | 'verified' | 'requires-verification' | 'apply-failed' | 'verification-failed';
  /** 未交付时保留的二进制补丁。相邻的 JSON 只记录状态和版本。 */
  readonly patchPath?: string;
}
