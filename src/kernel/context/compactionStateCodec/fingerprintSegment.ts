
/** 单条消息的指纹片段（按消息对象身份缓存；toolCalls 变更即失效）。 */
export interface FingerprintSegment {
  readonly role: string;
  readonly content: string;
  readonly toolCallId: string | undefined;
  readonly toolCallsKey: string;
  readonly length: number;
  readonly value: number;
}
