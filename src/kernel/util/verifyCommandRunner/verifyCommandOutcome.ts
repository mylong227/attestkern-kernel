
/** 单次验证执行结果（全部状态显式回传，不靠异常表达）。 */
export interface VerifyCommandOutcome {
  /** 命令是否真的被 spawn 起来（工具链缺失时为 false）。 */
  readonly ran: boolean;
  /** 退出码为 0 且未超时时为 true（`ran:false` 时恒为 false）。 */
  readonly ok: boolean;
  /** 退出码（被终止/未执行时为 null）。 */
  readonly exitCode: number | null;
  /** stdout + stderr 合并文本（超限已截断）。 */
  readonly output: string;
  /** 是否因超时被终止。 */
  readonly timedOut: boolean;
  /** 输出是否因超过字节上限被截断。 */
  readonly truncated: boolean;
  /** spawn 层面的错误信息（未执行/异常退出时给可读原因；成功时为 undefined）。 */
  readonly error: string | undefined;
}
