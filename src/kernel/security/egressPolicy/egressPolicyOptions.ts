import { type SsrfOptions } from "../ssrfGuard.ts";

/** 出站策略选项。 */
export interface EgressPolicyOptions {
  /** 覆盖环境（测试）。 */
  readonly env?: Record<string, string | undefined> | undefined;
  /** 覆盖 SSRF 选项（测试）。 */
  readonly ssrf?: SsrfOptions | undefined;
  /** DNS 解析注入（测试）。 */
  readonly lookup?: ((host: string) => Promise<readonly string[]>) | undefined;
}
