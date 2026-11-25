import type { WasmMemoryDecl } from "./wasmMemoryDecl.ts";

/** 解析结论。 */
export type WasmMemoryScan =
  | { readonly ok: true; readonly memories: readonly WasmMemoryDecl[] }
  | { readonly ok: false; readonly reason: string };
