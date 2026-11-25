
/** 投影后的单条消息（kind 区分对话消息 / 工具结果 / 系统提示）。 */
export interface WorkbenchMessage {
  readonly seq: number | undefined;
  readonly kind: 'message' | 'tool' | 'notice';
  /** kind='message' 时的角色。 */
  readonly role?: 'user' | 'assistant' | 'system';
  /** kind='tool' 的字段。 */
  readonly toolName?: string;
  readonly callId?: string;
  readonly ok?: boolean;
  /** true = 工具已发起、结果未回（UI 呈现「运行中」）；结果到达后为 undefined。 */
  readonly pending?: boolean;
  readonly files?: readonly string[];
  /** kind='notice' 的说明文本。 */
  readonly text?: string;
  readonly content: string;
  readonly reasoning?: string;
  readonly timestamp: string;
}
