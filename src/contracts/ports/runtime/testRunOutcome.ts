/** Bounded output from a verification command that actually ran. */
export interface TestRunOutcome {
  /** 仅由受信运行器在独立通道校验本次运行完整性后提供。不得由合并日志推断。 */
  readonly attemptId?: string;
  readonly confirmedTests?: {
    /** 只有独立报告能证明本次实际覆盖的工作区相对路径。 */
    readonly coveredPaths?: readonly string[];
    readonly total: number;
    readonly passed: number;
    readonly failed: number;
  };
  readonly exitCode: number | null;
  readonly output: string;
  readonly timedOut: boolean;
  readonly truncated?: boolean | undefined;
}
