/** 只读建议。路径仅用于说明选择范围，任何检查都需要宿主另行授权。 */
export interface VerificationPlan {
  /** 由 SDK 生成的检查范围摘要，不表达执行授权。 */
  readonly planId?: string;
  readonly schemaVersion: 1;
  readonly checks: readonly {
    readonly directory: string;
    readonly command: string;
    readonly source: 'configured' | 'detected';
    readonly authorization: 'required';
    readonly paths: readonly string[];
  }[];
  readonly gaps: readonly {
    readonly path: string;
    readonly reason:
      | 'workspace-unavailable' | 'no-inputs' | 'input-limit' | 'unsafe-path'
      | 'unreadable-evidence' | 'invalid-manifest' | 'manager-conflict' | 'unsupported-manager'
      | 'shared-input' | 'no-test-command' | 'unsupported-file';
  }[];
}
