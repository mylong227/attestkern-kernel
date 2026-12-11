import type { ResolvedSsrfPolicy } from '../../security/ssrfPolicy/resolvedSsrfPolicy.ts';

/** 网络外联守卫配置。 */
export interface NetworkEgressOptions {
  /** socket 空闲超时（毫秒），缺省见 defaults/egress-proxy.json；0 禁用。 */
  readonly idleTimeoutMs?: number | undefined;
  /** 当前代理的随机客户端凭据；启动器回填，仅传递给获准子进程。 */
  proxyToken?: string | undefined;
  /** 代理专用凭证头，按精确主机隔离；有凭证的目标拒绝透明 CONNECT。 */
  readonly injectCredentials?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** 出站旁路证据，不含正文或凭证。 */
  readonly onEgress?: (record: { readonly host: string; readonly decision: 'allow' | 'deny' | 'error'; readonly sentBytes: number; readonly receivedBytes: number }) => void;
  /** 允许的主机后缀列表。 */
  readonly allowedHosts: readonly string[];
  /**
   * 允许的目标端口列表（可选，D5 白名单粒度）：非空时 CONNECT 只放行这些端口
   *（`EgressProxy` 消费；缺省空 = 端口不限，仅受 1–65535 合法区间约束）。
   * 典型取值 `[443]`（纯 HTTPS 出站）。
   */
  readonly allowedPorts?: readonly number[] | undefined;
  /**
   * 是否拦截私有/链路本地地址（SSRF 防护，默认 true）。
   * 即使主机在白名单内，命中私有网段/云元数据 IP 也一律拒绝——白名单不能覆盖 SSRF。
   * 仅当调用方明确信任本地环路场景时才置 false（如仅允许 localhost 调试）。
   */
  readonly blockPrivateRanges?: boolean;
  /**
   * SSRF 策略表（可配置）：元数据主机 / 内网域名后缀 / IPv4 网段。缺省用默认档。
   * 由组合根从配置解析后注入（resolveSsrfPolicy(config.ssrfPolicy)），与 SsrfGuard 同源。
   */
  readonly policy?: ResolvedSsrfPolicy | undefined;
  /**
   * DNS 解析注入（可选，测试用）：域名 → IP 列表。缺省用 `node:dns/promises`。
   * 解析结果经复核后固定为代理连接地址；字面量判定不受它影响。
   */
  readonly lookup?: ((hostname: string) => Promise<readonly string[]>) | undefined;
  /** 出口档位：guard 校验进程内 fetch，proxy 使用显式代理，blocked 拒绝受管客户端出站；不声称封锁原生 socket。 */
  readonly mode?: 'guard' | 'proxy' | 'blocked' | undefined;
  /** 本地代理端口；显式 proxy 档必填，受管代理启动后回填供 shell 动态读取。 */
  proxyPort?: number | undefined;
}
