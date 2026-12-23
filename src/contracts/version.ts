/**
 * 公开 API 版本契约（@public）。
 *
 * 语义化版本约定：
 * - 次版本号 bump 代表新增 @public API；
 * - @beta API 的增删改不触发版本号变更（实验性，随时可能调整）；
 * - @deprecated API 在某个次版本标记，至少保留一个次版本后移除。
 *
 * 位置口径（M12）：契约常量住 `contracts`（根 `src/version.ts` 的兼容再导出已随 facade 收口删除），
 * 这样 kernel/protocols 引用版本时不产生「实现层 → 根入口」的回指。
 */
export { API_VERSION } from './version/apiVersion.ts';
export type { ApiVersion } from "./version/apiVersion.ts";
