import type { ResolvedSsrfPolicy } from '../../security/ssrfPolicy.ts';

/** 网络外联守卫配置。 */
export interface NetworkEgressOptions {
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
   * 仅影响「域名解析后复核私网」这一层，字面量判定不受它影响。
   */
  readonly lookup?: ((hostname: string) => Promise<readonly string[]>) | undefined;
  /**
   * egress 执行档位（R2 文件+网络成对隔离）：
   * - `'guard'`（缺省，现状行为）：只校验不代理——JS fetch 路径按 allowlist/SSRF 拒绝；
   * - `'proxy'`：全部出站强制经本地白名单代理（TLS 终止在代理、凭证仅代理层可见）；
   * - `'blocked'`：全部出站拒绝（无代理能力时的降档，比 guard 严格）。
   * 缺省 `'guard'` = 行为不变；`'proxy'` 由组合根启动代理并注入。
   */
  readonly mode?: 'guard' | 'proxy' | 'blocked' | undefined;
  /**
   * 本地代理端口（`mode:'proxy'` 时必填）：沙箱内出站被强制指向 127.0.0.1:proxyPort。
   * 由 `EgressProxyLauncher` 分配随机回环端口后回填。
   */
  readonly proxyPort?: number | undefined;
}
