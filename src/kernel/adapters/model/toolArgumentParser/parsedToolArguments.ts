
/** 参数解析结果（`error` 非空表示不可修复，调用方必须 fail-closed）。 */
export interface ParsedToolArguments {
  /** 解析出的参数对象；不可修复时为空对象。 */
  readonly arguments: Record<string, unknown>;
  /** 不可修复的错误说明；可修复或本来合法时为 undefined。 */
  readonly error?: string | undefined;
  /** 是否经过了修复（观测用）。 */
  readonly repaired?: boolean | undefined;
}
