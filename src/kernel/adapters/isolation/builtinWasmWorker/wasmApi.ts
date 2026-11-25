import type { WasmMemoryFace } from "./wasmMemoryFace.ts";
import type { WasmModuleCtor } from "./wasmModuleCtor.ts";

/** `WebAssembly` 全局的最小面。 */
export interface WasmApi {
  /** `WebAssembly.Memory`（用于 `instanceof` 判定与类型标注）。 */
  readonly Memory: new (descriptor: { readonly initial: number }) => WasmMemoryFace;
  readonly Module: WasmModuleCtor;
  compile(bytes: Uint8Array): Promise<object>;
  instantiate(
    module: object,
    imports: Record<string, never>,
  ): Promise<{ readonly exports: Record<string, unknown> }>;
}
