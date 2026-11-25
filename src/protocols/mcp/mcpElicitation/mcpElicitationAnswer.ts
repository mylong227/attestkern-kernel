
/** 规范化后的 elicitation 结果。 */
export interface McpElicitationAnswer {
  /** 用户动作。 */
  readonly action: 'accept' | 'decline' | 'cancel' | 'unknown';
  /** 表单内容（accept 时存在）。 */
  readonly content: Readonly<Record<string, unknown>>;
}
