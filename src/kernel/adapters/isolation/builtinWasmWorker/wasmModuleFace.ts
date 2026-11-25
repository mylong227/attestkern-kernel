
/**
 * 最小 `WebAssembly` 类型面（只声明本文件用到的三件事）。
 *
 * 为什么不直接依赖 DOM lib：主 tsconfig 的 `lib` 只有 `ES2024`（`@types/node` 也不声明 `WebAssembly`），
 * 为一个 worker 给整个 Node 项目引入 DOM 全局会**扩大所有文件的可用全局**（如 `document`、`window`）
 * ——那与本仓"类型面即约束"的一贯口径相反。故就地声明用到的那部分，范围最小、意图明确。
 */
export interface WasmModuleFace {
  /** 模块 import 列表（用于"默认拒绝全部 import"的判定）。 */
  readonly imports?: never;
}
