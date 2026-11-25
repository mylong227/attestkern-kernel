
/**
 * 指定 JSON Schema（上游的 `json_schema` 档）。
 *
 * `name` 是 OpenAI 侧**必填**的格式名（`^[a-zA-Z0-9_-]{1,64}$`）；Anthropic 侧用它作强制工具名；
 * Ollama 侧忽略。故本字段在设计上是"必须给"而不是"可选"——避免某条通路到了发送时才发现缺名。
 */
export interface JsonSchemaResponseFormat {
  readonly kind: 'json-schema';
  /** 格式名（同上；各适配器须保证它满足上游的命名约束）。 */
  readonly name: string;
  /** JSON Schema（对象形态；本仓不引入 schema 校验库，故原样透传）。 */
  readonly schema: Readonly<Record<string, unknown>>;
  /** 严格模式（仅 OpenAI 系定义；缺省不发该字段，尊重端点默认）。 */
  readonly strict?: boolean | undefined;
}
