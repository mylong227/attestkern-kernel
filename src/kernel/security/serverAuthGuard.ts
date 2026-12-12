/**
 * 服务端暴露守卫：绑定地址与 Bearer 令牌的**唯一裁决点**。
 *
 * 背景（2026-09-19 审计发现的真缺口）：`httpServer.listen(port)` 未指定地址 ⇒ Node 默认绑
 * `0.0.0.0`，而该服务能驱动 agent 执行任意工具（含 `--auto-approve`）——等于把「无鉴权的
 * 远程代码执行入口」暴露到局域网。本类把规则写死成一处，供 HTTP 路由与 WS 升级共同消费：
 *
 * 1. **默认只绑回环**（127.0.0.1 / ::1 / localhost）；
 * 2. **非回环绑定必须配令牌**，否则拒绝启动（fail-closed，绝不静默开在公网）；
 * 3. 配了令牌后，除 `/healthz` 与 `/readyz`（存活/就绪探针，只回状态与 uptime，不泄露任何
 *    会话/工作区数据）外一律要求 `Authorization: Bearer <token>`，HTTP 与 WebSocket 一视同仁。
 *    就绪探针必须免鉴权：容器编排/进程管理器做 readiness 检查时不会携带本服务的令牌，
 *    401 会让 `/readyz` 在它唯一的使用场景里失效（2026-10-27 冒烟实测）。
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * 回环地址集合（**裸**主机名形态）：`::1` 不带方括号。
 *
 * 比较前一律经 {@link ServerAuthGuard.normalizeHost} 剥括号——WHATWG URL 的 `hostname`
 * 保留 IPv6 方括号（`new URL('http://[::1]:p').hostname === '[::1]'`），裸写集合与
 * 带括号的取值永不相交。
 */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost']);

/** 无需鉴权的路径（健康探针：只回状态与 uptime，不含任何会话/工作区数据）。 */
const PUBLIC_PATHS: ReadonlySet<string> = new Set(['/healthz', '/readyz']);

/** 服务端暴露守卫。 */
export class ServerAuthGuard {
  /** 默认绑定地址（只绑回环：本机单用户是默认形态）。 */
  public static readonly DEFAULT_HOST = '127.0.0.1';

  /** 令牌环境变量名。 */
  public static readonly TOKEN_ENV = 'ATTESTKERN_SERVE_TOKEN';

  /** 浏览器同源静态资源/下载使用的会话 cookie 名（HttpOnly，避免把令牌暴露给 JS）。 */
  public static readonly COOKIE_NAME = 'attestkern_serve_token';

  /** 绑定地址环境变量名。 */
  public static readonly HOST_ENV = 'ATTESTKERN_SERVE_HOST';

  /** 期望的令牌（空串表示未启用鉴权）。 */
  private readonly token: string;

  /**
   * 显式允许的非回环 Origin（精确匹配；`'*'` = 全放行，仅限调用方显式配置 CORS 时）。
   *
   * 默认空 = 只允许回环页面（旧行为）。没有它，`corsOrigin: 'https://app.example.com'`
   * 这类选项只能写 CORS 头、请求仍被 Origin 防线 401——选项是死的（MCP-3，2026-11-06）。
   */
  private readonly allowedOrigins: ReadonlySet<string>;

  /**
   * 显式允许的 Host 头主机名（精确匹配；`'*'` = 全放行）。
   *
   * DNS rebinding 防线：evil.com 解析到 127.0.0.1 后，浏览器仍发 `Host: evil.com`——
   * 只查 Origin 会漏掉不带 Origin 的顶级导航/`<script>` 请求。默认只认回环主机名；
   * 非回环绑定（LAN 服务）由调用方把绑定主机传进来，或显式 `'*'`。
   */
  private readonly allowedHosts: ReadonlySet<string>;

  /**
   * @param token 期望令牌（空/未提供表示不启用鉴权；仅在回环绑定时允许）。
   * @param allowedOrigins 显式允许的非回环 Origin（缺省空；`'*'` 全放行）。
   * @param allowedHosts 显式允许的 Host 主机名（缺省空 = 只认回环；`'*'` 全放行）。
   */
  public constructor(
    token?: string | undefined,
    allowedOrigins: readonly string[] = [],
    allowedHosts: readonly string[] = [],
  ) {
    this.token = (token ?? '').trim();
    this.allowedOrigins = new Set(allowedOrigins.map((origin) => origin.trim()).filter(Boolean));
    this.allowedHosts = new Set(
      allowedHosts
        .map((host) => ServerAuthGuard.normalizeHost(host))
        .filter((host) => host !== ''),
    );
  }

  /**
   * 主机名归一：去首尾空白、小写、**剥掉一层 IPv6 方括号**。
   *
   * 全仓唯一口径（R4/p06-4）：比较面（白名单/回环判定/Host 头）一律用裸主机名，
   * 加括号只发生在展示层（{@link ServerAuthGuard.bracketedHost} 生成的 URL）。
   * `new URL('http://[fd00::5]:8080').hostname` 返回 `[fd00::5]`，而
   * `bindHostAllowList('fd00::5')` 返回裸形态——旧实现两侧不归一，具体 IPv6 绑定下
   * `Host` 恒不匹配，服务对所有请求 401。
   * @param host 任意形态的主机名（裸 / 带括号 / 带空白）。
   * @returns 归一后的裸小写主机名（空输入为空串）。
   */
  public static normalizeHost(host: string): string {
    const trimmed = host.trim().toLowerCase();
    return trimmed.startsWith('[') && trimmed.endsWith(']')
      ? trimmed.slice(1, -1)
      : trimmed;
  }

  /**
   * 展示层主机名：IPv6 加方括号，其余原样。
   *
   * 加括号只用于拼 URL（`http://[::1]:8080/health`）或对外 `host:port` 文案；
   * 任何**比较**都必须走 {@link ServerAuthGuard.normalizeHost}。
   * @param host 主机名（裸或带括号皆可）。
   * @returns 可直接嵌入 URL 的主机名。
   */
  public static bracketedHost(host: string): string {
    const normalized = ServerAuthGuard.normalizeHost(host);
    return isIP(normalized) === 6 ? `[${normalized}]` : normalized;
  }

  /**
   * 把「绑定地址」翻译成 Host 白名单：通配绑定（`0.0.0.0` / `::`）无法预知对端用哪个
   * 主机名访问，交给 `'*'`；具体地址则精确允许该主机名（裸形态，见 `normalizeHost`）。
   *
   * @param bindHost 服务实际绑定的地址。
   * @returns 可直接传给构造函数的 Host 白名单。
   */
  public static bindHostAllowList(bindHost: string): readonly string[] {
    const normalized = ServerAuthGuard.normalizeHost(bindHost);
    return normalized === '0.0.0.0' || normalized === '::'
      ? ['*']
      : [normalized];
  }

  /**
   * 是否启用了令牌鉴权。
   *
   * @returns 启用时为 true。
   */
  public get enabled(): boolean {
    return this.token !== '';
  }

  /**
   * 生成一个高熵临时令牌（仅供本机 serve 进程使用；重启即失效）。
   * @returns 64 位十六进制字符串
   */
  public static generateToken(): string {
    return randomBytes(32).toString('hex');
  }

  /**
   * 构造首次页面响应下发的会话 cookie（HttpOnly + SameSite=Strict）。
   * @param token 服务端令牌
   * @returns Set-Cookie 头值
   */
  public static cookieHeader(token: string): string {
    return `${ServerAuthGuard.COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict`;
  }

  /**
   * 该地址是否是回环地址。
   *
   * @param host 绑定地址。
   * @returns 回环时为 true。
   */
  public static isLoopback(host: string): boolean {
    return LOOPBACK_HOSTS.has(ServerAuthGuard.normalizeHost(host));
  }

  /**
   * 起服务前的**绑定安全裁决**：非回环绑定必须配令牌。
   *
   * @param host 绑定地址。
   * @param token 令牌（可空）。
   * @throws 非回环且无令牌时抛出可执行的错误（调用方据此拒绝启动）。
   * @returns 无返回值（安全时静默通过）。
   */
  public static assertBindSafe(host: string, token?: string | undefined): void {
    if (ServerAuthGuard.isLoopback(host) || (token ?? '').trim() !== '') {
      return;
    }
    throw new AttestError(ErrorCode.PERMISSION_DENIED, 
      `拒绝以 ${String(host)} 启动：非回环绑定必须配令牌（否则等于把可执行任意工具的 RPC 暴露到网络）。` +
        `请设 ${String(ServerAuthGuard.TOKEN_ENV)}=<随机串> 后重试；仅本机使用请保持默认 ${String(ServerAuthGuard.DEFAULT_HOST)}。`,
    );
  }

  /**
   * 校验一条请求是否放行（HTTP 路由与 WS 升级共用）。
   *
   * @param request 原始请求（读 URL 与 Authorization 头）。
   * @returns 放行时为 true。
   */
  public verify(request: IncomingMessage, allowQueryToken = true): boolean {
    const url = request.url ?? '/';
    const path = url.split('?')[0] ?? '/';
    if (PUBLIC_PATHS.has(path)) {
      return true;
    }
    // 浏览器跨源防线：本地服务的 RPC/WS 能驱动 agent，任意网页都能向 127.0.0.1 发请求。
    // 无 Origin（CLI/curl）放行；有 Origin 则必须来自回环页面（http(s)://127.0.0.1 / localhost / [::1]）。
    if (!this.originAllowed(request)) {
      return false;
    }
    // DNS rebinding 防线（2026-11-07 审计 P0）：顶级导航 / `<script src>` 不带 Origin，
    // 只看 Origin 会把「evil.com 解析到 127.0.0.1」的页面放进来。Host 头在浏览器里恒为
    // 页面域名（evil.com），因此非回环 Host 必须拒绝。
    if (!this.hostAllowed(request)) {
      return false;
    }
    if (!this.enabled) {
      return true;
    }
    // 优先 Authorization 头（fetch / WS 走这条）；SSE 的 EventSource 无法设头，
    // 退化为 URL 查询参数 ?token=（同源 Bearer 令牌，值等价，故复用同一 matches）。
    const header = request.headers['authorization'];
    if (typeof header === 'string' && ServerAuthGuard.matches(header, this.token)) {
      return true;
    }
    const queryToken = allowQueryToken ? ServerAuthGuard.tokenFromQuery(url) : null;
    if (queryToken !== null && ServerAuthGuard.matches(`Bearer ${queryToken}`, this.token)) {
      return true;
    }
    // 静态资源/下载/WS 由浏览器自动带同源 cookie；令牌本身仍是 HttpOnly，JS 读不到。
    const cookieToken = ServerAuthGuard.tokenFromCookie(request);
    if (cookieToken !== null && ServerAuthGuard.matches(`Bearer ${cookieToken}`, this.token)) {
      return true;
    }
    return false;
  }

  /**
   * 校验请求的 `Origin`（仅在浏览器会带；无 Origin 视为非浏览器客户端）。
   *
   * 规则：无 Origin ⇒ 放行；显式允许列表（含 `'*'`）优先；否则只认回环 http(s) 页面。
   * @param request 原始请求
   * @returns 允许时为 true
   */
  private originAllowed(request: IncomingMessage): boolean {
    const origin = request.headers['origin'];
    if (origin === undefined) return true;
    if (typeof origin !== 'string') return false;
    if (this.allowedOrigins.has('*') || this.allowedOrigins.has(origin)) return true;
    try {
      const url = new URL(origin);
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        ServerAuthGuard.isLoopback(url.hostname)
      );
    } catch {
      return false;
    }
  }

  /**
   * 校验请求的 `Host` 头（DNS rebinding 防线）。
   *
   * 规则：无 Host（HTTP/1.0 / 非浏览器客户端）⇒ 放行；有 Host ⇒ 主机名必须是回环，
   * 或命中显式白名单（`'*'` 全放行）。浏览器请求恒带 Host，故 rebinding 页面
   * （`Host: evil.com`）即使不带 Origin 也会在此被拒。
   * @param request 原始请求
   * @returns 允许时为 true
   */
  private hostAllowed(request: IncomingMessage): boolean {
    const host = request.headers['host'];
    if (host === undefined) return true;
    if (typeof host !== 'string') return false;
    const hostname = ServerAuthGuard.hostnameOfHostHeader(host);
    if (hostname === undefined) return false;
    // 比较前归一（剥 IPv6 方括号）：白名单条目也在构造期归一，两侧同一口径。
    const normalized = ServerAuthGuard.normalizeHost(hostname);
    if (ServerAuthGuard.isLoopback(normalized)) return true;
    return this.allowedHosts.has('*') || this.allowedHosts.has(normalized);
  }

  /**
   * 从 Host 头取主机名（兼容 `host:port` 与 `[::1]:port`）。
   * @param host Host 头原文
   * @returns 小写主机名；无法解析时为 undefined
   */
  private static hostnameOfHostHeader(host: string): string | undefined {
    try {
      return new URL(`http://${host.trim()}`).hostname.toLowerCase();
    } catch {
      return undefined;
    }
  }

  /**
   * 常量时间比较 `Bearer <token>`（避免按字符提前返回导致的时序侧信道）。
   *
   * @param header Authorization 头原文。
   * @param token 期望令牌。
   * @returns 匹配时为 true。
   */
  private static matches(header: string, token: string): boolean {
    const prefix = 'Bearer ';
    if (!header.startsWith(prefix)) {
      return false;
    }
    const provided = Buffer.from(header.slice(prefix.length).trim(), 'utf8');
    const expected = Buffer.from(token, 'utf8');
    if (provided.length !== expected.length) {
      return false;
    }
    return timingSafeEqual(provided, expected);
  }

  /**
   * 从请求 URL 的查询参数中取 `token`（SSE 鉴权专用：EventSource 无法带 Authorization 头）。
   * @param url 原始请求 URL（含查询串）。
   * @returns 令牌原文；不存在或无法解析时返回 null。
   */
  private static tokenFromQuery(url: string): string | null {
    const q = url.indexOf('?');
    if (q === -1) {
      return null;
    }
    try {
      return new URLSearchParams(url.slice(q + 1)).get('token');
    } catch {
      return null;
    }
  }

  /**
   * 从 Cookie 头取会话令牌。
   * @param request 原始请求
   * @returns 令牌原文；不存在时返回 null
   */
  private static tokenFromCookie(request: IncomingMessage): string | null {
    const header = request.headers.cookie;
    if (typeof header !== 'string') return null;
    for (const part of header.split(';')) {
      const eq = part.indexOf('=');
      if (eq === -1) continue;
      if (part.slice(0, eq).trim() !== ServerAuthGuard.COOKIE_NAME) continue;
      return part.slice(eq + 1).trim();
    }
    return null;
  }
}
