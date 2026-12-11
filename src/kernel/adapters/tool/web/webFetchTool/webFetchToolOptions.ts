import type { SsrfOptions } from "../../../../../contracts/ports/security/ssrfOptions.ts";
import type { FetchedDocument } from "./fetchedDocument.ts";
import type { WebFetchLimits } from "./webFetchLimits.ts";

/** 网页抓取工具选项。 */
export interface WebFetchToolOptions {
  /** A custom document transport executes trusted host code outside the built-in connection policy. */
  readonly trustedTransport?: boolean | undefined;
  /**
   * 抓取实现（可选）：注入后完全替代内置 `fetch`（单测零网络）。
   * 未注入时使用内置实现（Node 内置 `fetch`）。
   */
  readonly fetchDocument?: (url: string, maxBytes: number, timeoutMs: number) => Promise<FetchedDocument>;
  /**
   * SSRF 选项（可选）：组合根从 `config.ssrfPolicy` 解析后经种子注入（M23 断线清偿——
   * 此前策略表声明/校验/透传三层齐全但运行时只喂默认档）。缺省 undefined = 现行行为
   * （env 判定 + 内置默认档），零行为变更。
   */
  readonly ssrf?: SsrfOptions | undefined;
  /**
   * 工具级限额（已解析的 `limits.tools`；缺省取 `defaults/limits.json`）。
   *
   * 缺省值此前写死在本文件（200_000 / 30_000），改一次要改代码重发；
   * 现由 `attestkern.json` 的 `limits.tools` 或 `ATTESTKERN_WEB_FETCH_*` 覆盖。
   * 调用参数 `max_bytes` / `timeout_ms` 仍是逐次覆盖的最高优先。
   */
  readonly limits?: WebFetchLimits;
}
