
import type { WebSearchResult } from "./webSearchProvider/webSearchResult.ts";
export type { WebSearchResult } from "./webSearchProvider/webSearchResult.ts";

/** 搜索 provider。 */
export interface WebSearchProvider {
  /** provider 名（日志/诊断用）。 */
  readonly name: string;
  /**
   * 执行搜索。
   * @param query 查询词。
   * @returns 结果列表（按 provider 相关性排序）。
   */
  search(query: string): Promise<readonly WebSearchResult[]>;
}
