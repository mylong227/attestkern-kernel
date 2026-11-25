
/** 轨迹中的单次工具调用投影（确定性摘要：同 name + 同参数 = 同指纹）。 */
export interface TrajectoryCall {
  /** 工具调用 id。 */
  readonly callId: string;
  /** 工具名。 */
  readonly name: string;
  /** 参数 JCS 摘要（SHA-256 hex；指纹循环检测用）。 */
  readonly argsDigest: string;
  /** 执行结果（tool_result 配对后回填；未配对为 undefined）。 */
  readonly ok?: boolean | undefined;
}
