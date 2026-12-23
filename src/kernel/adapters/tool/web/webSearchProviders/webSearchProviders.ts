import { adapterEnvironment } from '../../../../config/api/adapterEnvironment.ts';
import { WebSearchTool } from "../webSearchTool.ts";
import { BraveWebSearch } from "./braveWebSearch.ts";
import { TavilyWebSearch } from "./tavilyWebSearch.ts";

export class WebSearchProviders {
  /**
   * 按环境变量构造 provider。
   * @param env 环境变量（测试可注入）。
   * @param fetchImpl fetch 实现（测试可注入，默认全局 fetch）。
   * @returns 搜索工具；无 key 时为 undefined。
   */
  public static fromEnv(
    env: NodeJS.ProcessEnv = adapterEnvironment.current(),
    fetchImpl: typeof fetch = fetch,
  ): WebSearchTool | undefined {
    const brave = env['BRAVE_API_KEY'];
    if (brave !== undefined && brave.trim() !== '') {
      return new WebSearchTool({
        provider: new BraveWebSearch(brave.trim(), fetchImpl),
      });
    }
    const tavily = env['TAVILY_API_KEY'];
    if (tavily !== undefined && tavily.trim() !== '') {
      return new WebSearchTool({
        provider: new TavilyWebSearch(tavily.trim(), fetchImpl),
      });
    }
    return undefined;
  }
}
