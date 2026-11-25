
/** Gemini 函数调用。 */
export interface GeminiFunctionCall {
  /** 调用 id（官方新版本返回；缺省时由适配器合成）。 */
  readonly id?: string;
  /** 函数名。 */
  readonly name?: string;
  /** 参数（对象；兼容端点可能给 JSON 字符串）。 */
  readonly args?: unknown;
  /** 思考签名（多轮思考 + 工具必须原样回传）。 */
  readonly thoughtSignature?: string;
}
