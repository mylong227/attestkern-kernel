
/** 策略的可选覆盖项（缺省取保守默认值）。 */
export interface SelfVerifyPolicyOptions {
  /**
   * 测试命令。**显式给出即视为「用户已确认该命令可跑」**，跳过测试症状探测；
   * 缺省时由 `SelfVerifyCommandDetector` 从工作区证据推断。
   */
  readonly command?: string;
  /** 同一会话两次自验证之间的最小间隔（毫秒），防抖。 */
  readonly cooldownMs?: number;
  /** 同一会话最多触发的自验证次数（预算硬上限）。 */
  readonly maxRunsPerSession?: number;
  /** 单次测试命令超时（毫秒）。 */
  readonly timeoutMs?: number;
  /** 单路输出缓冲上限（字节）。 */
  readonly maxOutputBytes?: number;
  /** 回灌摘要的行数上限。 */
  readonly maxDigestLines?: number;
}
