
/** wasm 线性内存（只用到 `buffer`）。 */
export interface WasmMemoryFace {
  readonly buffer: ArrayBuffer;
}
