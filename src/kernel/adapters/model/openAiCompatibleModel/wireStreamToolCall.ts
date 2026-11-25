
/** 流式工具调用增量（index/id/name/arguments 均可缺失；槽位判定见 `toolSlotOf`）。 */
export interface WireStreamToolCall {
  readonly index?: number | undefined;
  readonly id?: string | undefined;
  readonly function?: { readonly name?: string; readonly arguments?: string };
}
