
/** Gemini 函数结果。 */
export interface GeminiFunctionResponse {
  /** 配对 id（与 functionCall 的 id 对应）。 */
  readonly id?: string;
  /** 函数名（Gemini 的必填配对键）。 */
  readonly name: string;
  /** 结果载荷（Gemini 要求是对象）。 */
  readonly response: Record<string, unknown>;
}
