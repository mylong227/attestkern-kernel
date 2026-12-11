import type { ChromeLocatorOptions, ChromeLookup } from "../chromeLocator.ts";

/** 探测输入（全部可注入，便于测试脱离本机环境）。 */
export interface BrowserAvailabilityInput {
  /** 浏览器定位选项（透传给 {@link ChromeLocator.locate}）。 */
  readonly locator?: ChromeLocatorOptions | undefined;
  /** 浏览器定位函数（默认 {@link ChromeLocator.locate}）。 */
  readonly locate?: ((options: ChromeLocatorOptions) => ChromeLookup) | undefined;
  /** 环境变量表（默认 `process.env`；读 `ATTESTKERN_CDP_ENDPOINT`）。 */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** 显式外部 CDP 端点（优先于环境变量）。 */
  readonly endpoint?: string | undefined;
  /** 端点自检函数（默认 fetch `/json/version`；resolve=可用，reject=不可用）。 */
  readonly probeEndpoint?: ((endpoint: string) => Promise<void>) | undefined;
  /** 端点自检超时毫秒数（默认 5s）。 */
  readonly timeoutMs?: number | undefined;
}
