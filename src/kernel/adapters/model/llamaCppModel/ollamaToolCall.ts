
/** Ollama 工具调用（arguments 可为对象或 JSON 字符串，两种都兼容）。 */
export interface OllamaToolCall {
  /**
   * 调用槽位下标（部分实现返回；Ollama 原生旧版本不返回 ⇒ 可选）。
   * 给了就按它分桶，使**同名并行调用**不再互相覆盖。
   */
  readonly index?: number | undefined;
  readonly function: {
    readonly name: string;
    readonly arguments: Record<string, unknown> | string;
  };
}
