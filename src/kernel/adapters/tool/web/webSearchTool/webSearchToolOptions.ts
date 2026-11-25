import type { WebSearchProvider } from "../../../../../contracts/ports/tool/webSearchProvider.ts";

/** 网络搜索工具选项（注入真实搜索实现，保持无第三方依赖）。 */
export interface WebSearchToolOptions {
  /** 搜索实现：关键词 → 结果摘要；未注入时工具明确报错不静默失败。 */
  readonly search?: (query: string) => Promise<string>;
  /** 结构化 provider（优先于 `search`；ACT-02）。 */
  readonly provider?: WebSearchProvider | undefined;
}
