
/** Gemini 内联二进制。 */
export interface GeminiInlineData {
  /** MIME 类型。 */
  readonly mimeType: string;
  /** 纯 base64（不带 data URI 前缀）。 */
  readonly data: string;
}
