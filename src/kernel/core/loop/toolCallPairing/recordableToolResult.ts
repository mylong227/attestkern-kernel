
/** 结果对象的最小形状（记录动作只需要这四个字段）。 */
export interface RecordableToolResult {
  /** 调用 id。 */
  readonly callId: string;
  /** 是否成功。 */
  readonly ok: boolean;
  /** 成功输出（可选）。 */
  readonly output?: string | undefined;
  /** 失败原因（可选）。 */
  readonly error?: string | undefined;
}
