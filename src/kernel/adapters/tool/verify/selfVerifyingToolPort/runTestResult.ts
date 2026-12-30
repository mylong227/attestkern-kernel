
/** 跑测试的结构化结果（供回灌文本与配对 trace 共用，避免二次推断真实结果）。 */
export interface RunTestResult {
  /** 回灌文本；测试通过/未跑时为 undefined（静默）。 */
  readonly note: string | undefined;
  /** 测试命令是否实际执行（受预算/冷却约束可能未跑）。 */
  readonly ran: boolean;
  /** 测试是否通过（ran=false 时 undefined）。 */
  readonly passed: boolean | undefined;
  readonly scope?: 'verified-paths' | 'command';
  /** 测试退出码（ran=false 时 undefined；超时记为 undefined）。 */
  readonly exitCode: number | undefined;
  /** 是否超时。 */
  readonly timedOut: boolean;
}
