/**
 * 错误目录的**兼容再导出**（实现已迁至 `contracts/errors/omniError.ts`）。
 *
 * 保留本文件是为了让既有导入路径（`src/omniError.ts` / 顶层的 `OmniError`、`ErrorCode`）
 * 逐字可用；实现与真相源在契约层，依赖图上不再出现 `contracts → 根实现` 的回指。
 */
export { ErrorCode, OmniError } from './contracts/errors/omniError.ts';
export type { ErrorCodeValue } from './contracts/errors/omniError.ts';
