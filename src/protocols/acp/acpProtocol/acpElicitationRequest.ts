
/**
 * `elicitation/create` 请求（form 模式）。
 *
 * schema 只使用 ACP 允许的扁平 JSON Schema：每个字段是 string/array 等原语。
 * 多选 = `type: 'array'` + `items.enum`；开放题 = `type: 'string'`。
 */
export interface AcpElicitationRequest {
  /** 会话 id（会话作用域）。 */
  readonly sessionId: string;
  /** 模式：form（本端只用这一种）。 */
  readonly mode: 'form';
  /** 给用户看的说明（题面）。 */
  readonly message: string;
  /** 扁平表单 schema。 */
  readonly requestedSchema: {
    readonly type: 'object';
    readonly properties: Record<string, unknown>;
    readonly required?: readonly string[];
  };
}
