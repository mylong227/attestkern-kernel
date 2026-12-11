import type { WebSearchProvider, WebSearchResult } from "../../../../../contracts/ports/tool/webSearchProvider.ts";
import { endpointDefaults } from "../../../../util/endpointDefaults.ts";
import { MAX_RESULTS, SEARCH_TIMEOUT_MS } from "./webSearchProvidersValues.ts";
import { ErrorCode, AttestError } from '../../../../../contracts/errors/attestError.ts';

export class TavilyWebSearch implements WebSearchProvider {
  /** provider 名。 */
  public readonly name = 'tavily';

  /**
   * @param apiKey Tavily API key。
   * @param fetchImpl fetch 实现。
   */
  public constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch,
  ) {}

  /**
   * 调 Tavily Search。
   * @param query 查询词。
   * @returns 搜索结果。
   */
  public async search(query: string): Promise<readonly WebSearchResult[]> {
    const response = await this.fetchImpl(endpointDefaults.urlOf('webSearchTavily'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: this.apiKey,
        query,
        max_results: MAX_RESULTS,
        search_depth: 'basic',
      }),
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `Tavily 搜索失败：HTTP ${String(response.status)}`);
    }
    const body = (await response.json()) as {
      results?: readonly { title?: string; url?: string; content?: string }[];
    };
    return (body.results ?? []).slice(0, MAX_RESULTS).map((item) => ({
      title: item.title ?? `(无标题)`,
      url: item.url ?? '',
      ...(item.content !== undefined ? { snippet: item.content } : {}),
    }));
  }
}
