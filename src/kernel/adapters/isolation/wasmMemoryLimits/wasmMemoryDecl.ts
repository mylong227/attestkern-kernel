
/** 单条内存的内存声明。 */
export interface WasmMemoryDecl {
  /** 初始页数（`min`）。 */
  readonly minPages: number;
  /** 最大页数（`max`）；**未声明上限时为 `undefined`** —— 调用方必须按"不可信"处理。 */
  readonly maxPages: number | undefined;
}
