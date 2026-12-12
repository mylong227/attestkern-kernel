import type { BrowserObservations } from "../browserObservations.ts";
import type { CdpClient } from "../cdpClient.ts";

/** 动作执行体依赖。 */
export interface CdpBrowserActionsOptions {
  /** CDP 客户端。 */
  readonly client: CdpClient;
  /** 页面会话 id。 */
  readonly session: string;
  /** 导航函数（由 BrowserSession 注入，复用其 load 等待逻辑）。 */
  readonly navigate: (url: string, waitMs: number, signal?: AbortSignal) => Promise<string>;
  /** console / 网络观测。 */
  readonly observations: BrowserObservations;
}
