/** Gemini wire 映射所需的解析后字段。 */
export interface GeminiWireMapperOptions {
  readonly apiKey: string;
  readonly model: string;
  readonly maxOutputTokens: number | undefined;
  readonly reasoningEffort: string | undefined;
}
