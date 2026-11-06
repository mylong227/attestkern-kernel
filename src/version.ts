/**
 * API 版本的**兼容再导出**（实现已迁至 `contracts/version.ts`）。
 *
 * 顶层 `API_VERSION` 的公开路径不变；依赖图上的版本常量属于契约层。
 */
export { API_VERSION } from './contracts/version.ts';
export type { ApiVersion } from './contracts/version.ts';
