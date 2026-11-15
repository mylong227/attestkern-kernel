/**
 * 确定性读缓存配置（M56）：`omniharness.json` / `OmniHarnessConfig.toolCache` 共用。
 *
 * 语义：只有 `enabled === true` 才在装配处包装 `CachedToolPort`（白名单纯读工具，
 * 按「工具 + 入参 + 工作区写代次」记忆；任何写提交全量失效）。`maxEntries` 是 LRU 上限。
 *
 * 缺省不配置 = 不包装（零行为变更）；本段在 alpha.21 前只有编程入口，配置文件与设置页
 * 都写不进去——这里补齐文件面。
 */
export interface ToolCacheConfig {
  /** 是否启用（缺省 false）。 */
  readonly enabled?: boolean | undefined;
  /** LRU 上限（正整数；缺省由 `CachedToolPort` 决定）。 */
  readonly maxEntries?: number | undefined;
}
