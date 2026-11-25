
/** 提示级反馈。 */
export interface GeminiPromptFeedback {
  /** 安全拦截原因（如 SAFETY / OTHER）。 */
  readonly blockReason?: string;
}
