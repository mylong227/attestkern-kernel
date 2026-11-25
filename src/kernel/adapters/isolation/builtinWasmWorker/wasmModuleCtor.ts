
/** `WebAssembly.Module`（只用到静态 `imports`）。 */
export interface WasmModuleCtor {
  imports(module: object): readonly { readonly module: string; readonly name: string }[];
}
