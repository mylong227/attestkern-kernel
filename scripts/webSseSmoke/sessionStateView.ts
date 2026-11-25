
/** state 投影（WorkbenchServer 投影的冒烟所需最小面）。 */
export interface SessionStateView {
  /** 待用户回答的提问（未出现时缺省）。 */
  pendingAsk?: { questions: { id: string }[] };
  /** 投影消息列表。 */
  messages: { role: string; content: unknown; kind?: string; toolName?: string }[];
}
