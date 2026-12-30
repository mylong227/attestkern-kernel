/** 本回合最近一次受控检查。结论只覆盖所示命令及观测到的工作区，不能代表整项交付。 */
export interface VerificationSummary {
  readonly schemaVersion: 1 | 2;
  /** v2 逐项保存执行目录和独立的 v1 测试证据。目录以仓库根为基准。 */
  readonly checks?: readonly {
    readonly directory: string;
    readonly verification: Omit<VerificationSummary, 'checks' | 'previous'>;
  }[];
  readonly environmentId?: string;
  readonly checkSetId?: string;
  readonly state: 'not-run' | 'inconclusive' | 'failed' | 'passed' | 'stale' | 'cancelled';
  readonly source: 'after-write' | 'turn-end' | 'legacy' | 'checklist' | 'none' | 'host-plan' | 'host-check';
  readonly reason: string;
  /** 命令标识，禁止输出原始命令和环境值。 */
  readonly commandId?: string;
  readonly attemptId?: string;
  readonly planId?: string;
  readonly isolationPolicyVersion?: string;
  readonly remainingRuns?: number;
  readonly requiredChecks?: number;
  readonly completedChecks?: number;
  readonly coverageId?: string;
  readonly scope?: 'workspace-command' | 'narrowed';
  readonly directory?: '.';
  readonly before?: string;
  readonly revision?: string;
  readonly exitCode?: number | null;
  readonly truncated?: boolean;
  readonly counts?: {
    readonly runner: string;
    readonly total: number;
    readonly passed: number;
    readonly failed: number;
  };
  /** 修复前的失败证据，最多一项。 */
  readonly previous?: Omit<VerificationSummary, 'previous'>;
}
