
/** 分层削减报告（可观测，不改变调用方语义）。 */
export interface ContextShaperReport {
  /** 被头尾裁剪的工具结果条数。 */
  readonly trimmedToolResults: number;
  /** 被头尾裁剪的 user/assistant 超大消息条数。 */
  readonly trimmedMessages: number;
  /** 被剪掉的旧工具结果条数。 */
  readonly snippedToolResults: number;
  /** 裁剪前后字符数。 */
  readonly beforeChars: number;
  readonly afterChars: number;
}
