
/** 一轮 prompt 的产出（供 ACP 服务端映射 stopReason）。 */
export interface AcpRunResult {
  /** 最终答复文本（模型未产出正文时为 undefined）。 */
  readonly finalText?: string | undefined;
  /** 实际执行步数。 */
  readonly steps: number;
  /** 是否被取消（取消令牌导致回合中止）。 */
  readonly aborted: boolean;
  /** 是否因步数/token 上限被截断。 */
  readonly truncated: boolean;
}
