/**
 * 出站 egress 策略（2026-10-22，P1-6 第一片）。
 *
 * `web_fetch` 这类模型可控的出站请求必须过一道**默认拒绝内网/元数据**的地板，并可选
 * 主机/端口允许清单。它不替代 OS 防火墙，而是把「模型给出的 URL」收窄到可复核范围。
 *
 * 环境变量：
 * - `ATTESTKERN_EGRESS_ALLOW_PRIVATE=1`：允许私有网段（本机 Ollama/本地服务场景，显式开）；
 * - `ATTESTKERN_EGRESS_ALLOW_HOSTS=a.com,.b.com`：非空时只允许精确/后缀命中；
 * - `ATTESTKERN_EGRESS_ALLOW_PORTS=80,443`：非空时只允许这些端口。
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../config/api/adapterEnvironment.ts';
import type { EgressVerdict } from "./egressPolicy/egressVerdict.ts";
import { SsrfGuard, type SsrfOptions } from './ssrfGuard.ts';
export type { EgressPolicyOptions } from "./egressPolicy/egressPolicyOptions.ts";
export type { EgressVerdict } from "./egressPolicy/egressVerdict.ts";

import type { EgressPolicyOptions } from "./egressPolicy/egressPolicyOptions.ts";

/**
 * 出站策略。同步检查 URL，异步解析时逐个检查返回的地址。
 */
export class EgressPolicy {
  public constructor(
    private readonly guard: Pick<SsrfGuard, 'inspectUrl' | 'inspectHost'>,
    private readonly resolveHost: NonNullable<EgressPolicyOptions['lookup']>,
    private readonly environment: () => NodeJS.ProcessEnv,
  ) {}

  /** 同一工具的所有请求、重定向和 DNS 校验共用这些值，不保留进程环境或凭据。 */
  public capture(ssrf?: SsrfOptions): EgressPolicyOptions {
    const env = this.environment();
    return Object.freeze({
      env: Object.freeze({
        [ENV.egressAllowHosts]: env[ENV.egressAllowHosts],
        [ENV.egressAllowPorts]: env[ENV.egressAllowPorts],
        [ENV.egressAllowPrivate]: env[ENV.egressAllowPrivate],
        [ENV.ssrfStrict]: env[ENV.ssrfStrict],
      }),
      ...(ssrf === undefined ? {} : { ssrf: Object.freeze({ ...ssrf }) }),
    });
  }

  /**
   * 判定 URL 是否允许出站。
   * @param rawUrl 目标 URL。
   * @param options 环境/SSRF 覆盖。
   * @returns 允许或拒绝原因。
   */
  public check(rawUrl: string, options: EgressPolicyOptions = {}): EgressVerdict {
    const env = options.env ?? this.environment();
    const url = this.parse(rawUrl);
    if (url === undefined) return { blocked: true, reason: `非法 URL（${String(rawUrl)}）` };
    if (url.username !== '' || url.password !== '') {
      return { blocked: true, reason: `URL 不得内嵌用户名/密码` };
    }
    const ssrf = this.guard.inspectUrl(
      url.href,
      this.ssrfOptionsOf(options, env),
    );
    if (ssrf.blocked) return { blocked: true, reason: ssrf.reason };
    const hosts = this.list(env[ENV.egressAllowHosts]);
    if (hosts.length > 0) {
      const host = url.hostname.toLowerCase();
      const allowed = hosts.some((entry) =>
        entry.startsWith('.') ? host.endsWith(entry) || host === entry.slice(1) : host === entry,
      );
      if (!allowed) return { blocked: true, reason: `主机不在 egress 允许清单: ${String(host)}` };
    }
    const rawPorts = env[ENV.egressAllowPorts];
    if (rawPorts?.trim()) {
      const ports = this.ports(rawPorts);
      const port = Number(url.port === '' ? (url.protocol === 'https:' ? '443' : '80') : url.port);
      if (!ports.includes(port))
        return { blocked: true, reason: `端口不在 egress 允许清单: ${String(port)}` };
    }
    return { blocked: false };
  }

  /**
   * 判定 URL（含 DNS 解析）：域名解析出的任一 IP 命中内网/元数据即拒绝。
   * @param rawUrl 目标 URL。
   * @param options 环境/DNS 覆盖。
   * @returns 允许或拒绝原因。
   */
  public async checkAsync(
    rawUrl: string,
    options: EgressPolicyOptions = {},
  ): Promise<EgressVerdict> {
    const resolved = await this.resolve(rawUrl, options);
    return resolved.blocked ? resolved : { blocked: false };
  }

  /** Resolves the exact addresses a transport is allowed to connect to. */
  public async resolve(
    rawUrl: string,
    options: EgressPolicyOptions = {},
  ): Promise<
    { readonly blocked: false; readonly addresses: readonly string[] } |
    { readonly blocked: true; readonly reason: string }
  > {
    const env = { ...(options.env ?? this.environment()) };
    const sync = this.check(rawUrl, { ...options, env });
    if (sync.blocked) return sync;
    const url = this.parse(rawUrl);
    if (url === undefined) return { blocked: true, reason: `非法 URL（${String(rawUrl)}）` };
    const host = url.hostname.replace(/^[\[]|[\]]$|\.$/gu, '');
    if (isIP(host) !== 0) return { blocked: false, addresses: [host] };
    let addresses: readonly string[];
    try {
      addresses = await (options.lookup ?? this.resolveHost)(host);
    } catch {
      return { blocked: true, reason: `DNS 解析失败（fail-closed）: ${String(host)}` };
    }
    const ssrfOptions: SsrfOptions = this.ssrfOptionsOf(
      { ...options, env },
      env,
    );
    for (const address of addresses) {
      if (isIP(address) === 0) return { blocked: true, reason: 'DNS 返回非 IP 地址' };
      const verdict = this.guard.inspectHost(address, ssrfOptions);
      if (verdict.blocked) return { blocked: true, reason: verdict.reason };
    }
    if (addresses.length === 0) {
      return { blocked: true, reason: `DNS 无地址（fail-closed）: ${String(host)}` };
    }
    return { blocked: false, addresses: [...addresses] };
  }

  /**
   * 组装 SSRF 选项：出站默认档（默认**拒绝**私网）+ 调用方显式覆盖 + 策略表。
   *
   * 2026-12-12 CR P2-5：旧实现是 `options.ssrf ?? 默认档` 的整体替换——组合根恒注入
   * `{ policy }`，于是 `ATTESTKERN_EGRESS_ALLOW_PRIVATE` 与 `ATTESTKERN_SSRF_STRICT`
   * 双双静默失效（前者让本地端点永远不可达，后者让严格档永远不生效）。
   * 现在先铺默认档再**逐字段**合并，且 strict 恒优先；策略表统一走
   * `SsrfGuard.ssrfOptionsFor`（不再各写一份 `{...defaults, policy}`）。
   * @param options 调用方选项（可带 ssrf 覆盖）。
   * @param env 环境变量表（缺省取进程环境）。
   * @returns 供 `inspectUrl` / `inspectHost` 使用的选项。
   */
  private ssrfOptionsOf(
    options: EgressPolicyOptions,
    env: Readonly<Record<string, string | undefined>>,
  ): SsrfOptions {
    const strict = env[ENV.ssrfStrict] === '1';
    const base: SsrfOptions = {
      allowPrivate: env[ENV.egressAllowPrivate] === '1',
      allowMetadata: false,
      resolveDns: true,
    };
    const merged: SsrfOptions = {
      ...base,
      ...(options.ssrf ?? {}),
      ...(strict ? { allowPrivate: false } : {}),
    };
    return SsrfGuard.ssrfOptionsFor(merged.policy, merged);
  }

  /** 解析 URL。
   * @param rawUrl 原始 URL。
   * @returns 合法 http(s) URL；否则 undefined。
   */
  private parse(rawUrl: string): URL | undefined {
    try {
      const url = new URL(rawUrl);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
      return url;
    } catch {
      return undefined;
    }
  }

  /** 代理与直接出站沿用同一端口范围，混合名单保留可用项。 */
  public ports(value: string | undefined): number[] {
    return this.list(value).map(Number).filter(port => Number.isInteger(port) && port > 0 && port <= 65535);
  }

  /**
   * 逗号分隔列表（去空白、小写）。
   * @param value 原始值。
   * @returns 规范化条目。
   */
  public list(value: string | undefined): string[] {
    if (value === undefined || value.trim() === '') return [];
    return value
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry !== '');
  }
}

export const egressPolicy = new EgressPolicy(
  new SsrfGuard(),
  async (host) => (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address),
  () => adapterEnvironment.current(),
);
