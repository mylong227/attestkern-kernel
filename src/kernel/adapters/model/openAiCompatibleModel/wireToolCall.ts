
/** wire 层工具调用类型。 */
export interface WireToolCall {
  readonly id: string;
  readonly function: {
    readonly name: string;
    readonly arguments: string;
  };
}
