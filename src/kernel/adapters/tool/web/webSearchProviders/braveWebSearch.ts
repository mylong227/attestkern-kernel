import type { WebSearchProvider, WebSearchResult } from "../../../../../contracts/ports/tool/webSearchProvider.ts";
import { endpointDefaults } from "../../../../util/endpointDefaults.ts";
import { MAX_RESULTS, SEARCH_TIMEOUT_MS } from "./webSearchProvidersValues.ts";
import { ErrorCode, AttestError } from '../../../../../contracts/errors/attestError.ts';

export class BraveWebSearch implements WebSearchProvider {
  /** provider 名。 */
  public readonly name = 'brave';

  /**
   * @param apiKey Brave API key。
   * @param fetchImpl fetch 实现。
   */
  public constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch,
  ) {}

  /**
   * 调 Brave Web Search。
   * @param query 查询词。
   * @returns 搜索结果。
   */
  public async search(query: string): Promise<readonly WebSearchResult[]> {
    const url = new URL(endpointDefaults.urlOf('webSearchBrave'));
    url.searchParams.set('q', query);
    url.searchParams.set('count', String(MAX_RESULTS));
    const response = await this.fetchImpl(url, {
      headers: {
        Accept: 'application/json',
        'X-Subscription-Token': this.apiKey,
      },
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `Brave 搜索失败：HTTP ${String(response.status)}`);
    }
    const body = (await response.json()) as {
      web?: { results?: readonly { title?: string; url?: string; description?: string }[] };
    };
    return (body.web?.results ?? []).slice(0, MAX_RESULTS).map((item) => ({
      title: item.title ?? `(无标题)`,
      url: item.url ?? '',
      ...(item.description !== undefined ? { snippet: item.description } : {}),
    }));
  }
}
