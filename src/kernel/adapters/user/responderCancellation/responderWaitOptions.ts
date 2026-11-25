
/** 等待用户回答的选项。 */
export interface ResponderWaitOptions {
  /** 会话 id（取消时用于清理挂起项）。 */
  readonly sessionId: string;
  /** 会话取消信号；缺省表示等待不可取消（仅限无信号的历史装配形态）。 */
  readonly signal?: AbortSignal | undefined;
}
