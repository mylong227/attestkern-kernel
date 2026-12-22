/**
 * MCP 客户端认证解析（端口 → 实现的第一片）。
 *
 * 口径：
 * - `bearer` / `oauth` 消费**已有访问令牌**（配置值 / 环境变量 / `mcp auth` 写入的本机令牌存储），
 *   生成 `Authorization` 头；
 * - `oauth` 的 `resource`/`authorizationServer` 用于 RFC 9728 资源元数据发现；浏览器授权码流由
 *   `mcp auth` 跑，本类只读结果（缺令牌即 fail-closed，不发匿名请求后静默失败）；
 * - 静态 `headers` 与认证头合并，认证头优先（避免配置里写死的旧 token 覆盖新 token）。
 */
import type { McpServerConfig } from '../../contracts/ports/mcp/mcpServerConfig.ts';
import type { McpProtectedResourceMetadata, McpAuthConfig } from '../../contracts/ports/mcp/mcpAuthConfig.ts';
import { createHash } from 'node:crypto';
import { McpOAuthTokenClient, type OAuthAccessToken } from './mcpOAuthTokenClient.ts';
import { OAuthEndpointGuard } from './oauthEndpointGuard.ts';
import { McpAuthTokenStore } from './mcpAuthTokenStore.ts';
import { McpSecretGuard } from './mcpSecretGuard.ts';
import type { HostLogger } from '../../contracts/ports/host/hostLogger.ts';
import { NoopHostLogger } from '../../contracts/ports/host/noopHostLogger.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 认证头缺失时抛出的可行动错误前缀。 */
export const MCP_AUTH_UNAVAILABLE = 'MCP_AUTH_UNAVAILABLE';

/**
 * 每个 SDK 连接器独立持有凭据缓存，连接器释放后缓存随之回收。
 */
export class McpAuthProvider {
  public constructor(
    private readonly storeFor: (path: string) => McpAuthTokenStore = (path) => new McpAuthTokenStore(path),
  ) {}

  /**
   * 解析请求头（async：oauth client credentials 可能需要取令牌）。
   * @param server 服务器配置。
   * @param env 环境变量（测试注入）。
   * @param now 受控时钟（测试注入）。
   * @param fetchImpl fetch 注入（测试用）。
   * @param logger 宿主日志能力（阶段3步骤3.4-c3-g，经 host.log 注入；缺省 no-op）。
   * @param homeDir 用户级归属根（经 host.home.dir() 注入；缺省用 env 的 ATTESTKERN_HOME）。
   * @returns 请求头（含 Authorization，若配置了认证）。
   * @throws 认证令牌缺失/空白时抛 `MCP_AUTH_UNAVAILABLE: ...`；令牌端点失败抛 `MCP_OAUTH_TOKEN_FAILED`。
   */
  public async headersOf(
    server: McpServerConfig,
    env: Record<string, string | undefined>,
    now: number = Date.now(),
    fetchImpl: typeof fetch = fetch,
    logger: HostLogger = new NoopHostLogger(),
    homeDir?: string | undefined,
  ): Promise<Record<string, string>> {
    const headers: Record<string, string> = { ...(server.headers ?? {}) };
    if (server.auth === undefined || server.auth.type === 'none') {
      return headers;
    }
    const token = await this.tokenOf(server, env, now, fetchImpl, logger, homeDir);
    if (token === undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, 
        `${String(MCP_AUTH_UNAVAILABLE)}: 服务器 "${String(server.name)}" 配置了 ${String(server.auth.type)} 认证，但没有可用令牌；` +
          `请设置 token/tokenEnv、先跑 \`attestkern mcp auth\`，或为 oauth 提供 tokenEndpoint + clientId + clientSecretEnv`,
      );
    }
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'authorization') delete headers[key];
    }
    headers['Authorization'] = `Bearer ${token}`;
    return headers;
  }

  /** 令牌缓存（按 server + tokenEndpoint + scopes；有界，避免长期运行无限增长）。 */
  private readonly tokenCache = new Map<string, OAuthAccessToken>();

  /** 缓存上限。 */
  private readonly MAX_CACHE = 50;

  /**
   * 通过 RFC 9728 发现受保护资源元数据。
   * @param resourceUrl 受保护资源 URL（MCP server url）。
   * @param fetchImpl fetch 注入（测试用）。
   * @returns 元数据。
   * @throws HTTP 非 2xx / JSON 非法 / 缺 resource 或 authorization_servers 时抛错。
   */
  public async discoverProtectedResource(
    resourceUrl: string,
    fetchImpl: typeof fetch = fetch,
  ): Promise<McpProtectedResourceMetadata> {
    // 2026-11-07 审计 P1-16：发现请求也必须有界——旧实现无超时/不限重定向/不设响应上限。
    OAuthEndpointGuard.assertSecure(resourceUrl, `MCP 资源元数据 resource`);
    const base = new URL(resourceUrl);
    // RFC 9728 §3.1：把 well-known 后缀插在 host 与 path 之间
    // （`https://mcp.example/mcp` → `https://mcp.example/.well-known/oauth-protected-resource/mcp`）。
    const suffix = '/.well-known/oauth-protected-resource';
    const path = base.pathname === '/' ? '' : base.pathname.replace(/\/$/u, '');
    const metadataUrl = new URL(`${suffix}${path}`, base.origin);
    metadataUrl.search = base.search;
    const response = await fetchImpl(metadataUrl, {
      headers: { accept: 'application/json' },
      // 元数据发现不应跨源跳转（重定向到攻击者主机 = 元数据投毒）。
      redirect: 'error',
      signal: AbortSignal.timeout(OAuthEndpointGuard.DISCOVERY_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `MCP 资源元数据发现失败: HTTP ${String(response.status)}`);
    }
    const text = await OAuthEndpointGuard.readText(response, `MCP 资源元数据`);
    let raw: unknown;
    try {
      raw = JSON.parse(text) as unknown;
    } catch {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, `MCP 资源元数据必须是 JSON 对象`);
    }
    if (typeof raw !== 'object' || raw === null) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, `MCP 资源元数据必须是 JSON 对象`);
    }
    const record = raw as Record<string, unknown>;
    const resource = record['resource'];
    const servers = record['authorization_servers'];
    if (
      typeof resource !== 'string' ||
      !Array.isArray(servers) ||
      servers.some((entry) => typeof entry !== 'string')
    ) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `MCP 资源元数据缺少 resource / authorization_servers`);
    }
    // RFC 9728 §3.3：resource 必须与构造元数据 URL 的标识**逐字相同**。
    // 不做 URL 规范化比较——`https://MCP.EXAMPLE:443/mcp` 与 `https://mcp.example/mcp`
    // 规范化后相等，但它们是不同的标识符；接受其一就会放过冒名/跨租户元数据。
    if (resource !== resourceUrl) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
        `MCP 资源元数据 resource 不匹配（期望 ${String(resourceUrl)}，实际 ${String(resource)}）；按 RFC 9728 §3.3 拒绝使用`,
      );
    }
    const scopes = record['scopes_supported'];
    return {
      resource,
      authorizationServers: servers as readonly string[],
      ...(Array.isArray(scopes) && scopes.every((scope) => typeof scope === 'string')
        ? { scopesSupported: scopes as readonly string[] }
        : {}),
      raw,
    };
  }

  /**
   * 读取/刷新本机存储中的 oauth 令牌。
   * @param server 服务器配置。
   * @param auth oauth 认证配置。
   * @param env 环境变量。
   * @param now 受控时钟。
   * @param fetchImpl fetch 注入。
   * @returns 未过期或刷新后的访问令牌；不可用时 undefined。
   */
  private async storedOauthToken(
    server: McpServerConfig,
    auth: McpAuthConfig,
    env: Record<string, string | undefined>,
    now: number,
    fetchImpl: typeof fetch,
    logger: HostLogger,
    homeDir: string | undefined,
  ): Promise<string | undefined> {
    if (auth.type !== 'oauth') return undefined;
    const resource = auth.resource ?? server.url;
    if (resource === undefined) return undefined;
    const store = this.storeFor(
      env[ENV.mcpTokensFile] ?? McpAuthTokenStore.defaultPath(homeDir ?? env[ENV.home] ?? ''),
    );
    // 2026-07-28：凭据绑定签发它的授权服务器，跨 issuer 一律不复用（fail-closed 重授权）。
    const stored = store.get(resource, auth.authorizationServer);
    if (
      stored !== undefined &&
      stored.accessToken.trim() !== '' &&
      stored.expiresAt > now + 30_000 &&
      (auth.clientId === undefined || stored.clientId === auth.clientId) &&
      (auth.tokenEndpoint === undefined || stored.tokenEndpoint === auth.tokenEndpoint)
    ) {
      return stored.accessToken;
    }
    if (stored?.refreshToken === undefined) return undefined;
    // 令牌是「哪个端点/客户端签发的」由存储决定；配置若显式给了不同值，拒绝刷新而不是把
    // 合法 refresh_token 发到另一个端点（配置写错不能变成凭据外泄）。
    if (
      (auth.tokenEndpoint !== undefined && auth.tokenEndpoint !== stored.tokenEndpoint) ||
      (auth.clientId !== undefined && auth.clientId !== stored.clientId) ||
      (auth.authorizationServer !== undefined && stored.issuer !== auth.authorizationServer)
    ) {
      return undefined;
    }
    const tokenEndpoint = auth.tokenEndpoint ?? stored.tokenEndpoint;
    const clientId = auth.clientId ?? stored.clientId;
    try {
      const secret =
        auth.clientSecret ?? (auth.clientSecretEnv ? env[auth.clientSecretEnv] : undefined);
      const refreshed = await McpOAuthTokenClient.refresh(
        {
          tokenEndpoint,
          clientId,
          refreshToken: stored.refreshToken,
          ...(secret !== undefined ? { clientSecret: secret } : {}),
          ...(auth.resource !== undefined ? { resource: auth.resource } : {}),
          fetchImpl,
        },
        now,
      );
      const issuer = stored.issuer ?? auth.authorizationServer;
      store.set({
        accessToken: refreshed.accessToken,
        expiresAt: refreshed.expiresAt,
        tokenEndpoint,
        clientId,
        resource,
        ...(issuer !== undefined ? { issuer } : {}),
        refreshToken: refreshed.refreshToken ?? stored.refreshToken,
        ...(stored.scopes !== undefined ? { scopes: stored.scopes } : {}),
      });
      return refreshed.accessToken;
    } catch (error) {
      logger.warn('mcp.auth.refresh_failed', {
        server: server.name,
        error: McpSecretGuard.redact(error instanceof Error ? error.message : String(error), [
          auth.clientSecret,
          auth.clientSecretEnv === undefined ? undefined : env[auth.clientSecretEnv],
        ]),
      });
      return undefined;
    }
  }

  /**
   * 取令牌：直接值 > tokenEnv > oauth client credentials（带缓存）。
   * @param server 服务器配置（含 name，用于缓存键）。
   * @param env 环境变量。
   * @param now 受控时钟。
   * @param fetchImpl fetch 注入。
   * @returns 非空令牌或 undefined。
   */
  private async tokenOf(
    server: McpServerConfig,
    env: Record<string, string | undefined>,
    now: number,
    fetchImpl: typeof fetch,
    logger: HostLogger,
    homeDir: string | undefined,
  ): Promise<string | undefined> {
    const auth = server.auth;
    if (auth === undefined || auth.type === 'none') return undefined;
    const direct = auth.type === 'bearer' ? auth.token : auth.accessToken;
    if (direct !== undefined) {
      const trimmed = direct.trim();
      // 显式空令牌 = 配错了，不再静默回退到 tokenEnv（避免把「空值」当成「没配」）。
      return trimmed === '' ? undefined : trimmed;
    }
    const envName = auth.tokenEnv;
    if (envName !== undefined) {
      const value = env[envName]?.trim();
      if (value !== undefined && value !== '') return value;
    }
    if (auth.type === 'oauth') {
      const stored = await this.storedOauthToken(server, auth, env, now, fetchImpl, logger, homeDir);
      if (stored !== undefined) return stored;
    }
    if (auth.type !== 'oauth' || auth.tokenEndpoint === undefined || auth.clientId === undefined) {
      return undefined;
    }
    const secretRaw =
      auth.clientSecret !== undefined && auth.clientSecret.trim() !== ''
        ? auth.clientSecret
        : auth.clientSecretEnv !== undefined
          ? env[auth.clientSecretEnv]
          : undefined;
    const secret = secretRaw?.trim();
    if (secret === undefined || secret === '') return undefined;
    // 凭据变更后不能命中旧令牌，缓存键不保留明文密钥。
    const key = JSON.stringify([
      server.name, server.url, homeDir ?? env[ENV.home], env[ENV.mcpTokensFile],
      createHash('sha256').update(secret).digest('hex'),
      auth.authorizationServer ?? '',
      auth.tokenEndpoint,
      auth.clientId,
      auth.resource ?? '',
      auth.scopes ?? [],
    ]);
    const cached = this.tokenCache.get(key);
    if (cached !== undefined && cached.expiresAt > now + 30_000) {
      return cached.accessToken;
    }
    this.tokenCache.delete(key);
    const token = await McpOAuthTokenClient.clientCredentials(
      {
        tokenEndpoint: auth.tokenEndpoint,
        clientId: auth.clientId,
        clientSecret: secret,
        ...(auth.resource !== undefined ? { resource: auth.resource } : {}),
        ...(auth.scopes !== undefined ? { scopes: auth.scopes } : {}),
        fetchImpl,
      },
      now,
    );
    this.tokenCache.set(key, token);
    while (this.tokenCache.size > this.MAX_CACHE) {
      const first = this.tokenCache.keys().next().value;
      if (first === undefined) break;
      this.tokenCache.delete(first);
    }
    return token.accessToken;
  }
}
