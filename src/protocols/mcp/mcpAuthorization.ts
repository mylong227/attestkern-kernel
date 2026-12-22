import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import type { McpAuthFlowOptions } from "./mcpAuthFlow/mcpAuthFlowOptions.ts";
import { McpAuthTokenStore, type McpStoredToken } from './mcpAuthTokenStore.ts';
import { McpCimd } from './mcpCimd.ts';
import { McpOAuthPkce, type OAuthCallback } from './mcpOAuthPkce.ts';
import { McpOAuthTokenClient } from './mcpOAuthTokenClient.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 每次授权独立持有回调服务和超时，令牌只在校验通过后写入。 */
export class McpAuthorization {
  public constructor(
    private readonly serverFor: () => Server,
    private readonly tokenStoreFor: (host: HostFacade) => Pick<McpAuthTokenStore, 'set'>,
    private readonly clock: {
      readonly now: () => number;
      readonly schedule: (callback: () => void, ms: number) => NodeJS.Timeout;
      readonly cancel: (timer: NodeJS.Timeout) => void;
    },
  ) {}

  /** 回调路径（`redirectUri` 的 path；其它任何请求都不属于本流程）。 */
  private readonly CALLBACK_PATH = '/callback';

  /**
   * 跑完一次授权，返回并持久化令牌。
   * @param options 端点/客户端/资源/回调。
   * @param host 宿主能力门面（阶段3步骤3.4-c3-g）：端口分配 / 归属目录 / 环境经此注入。
   * @returns 令牌。
   */
  public async run(options: McpAuthFlowOptions, host: HostFacade): Promise<McpStoredToken> {
    const pkce = McpOAuthPkce.create();
    const state = McpOAuthPkce.state();
    const issuer = options.issuer ?? new URL(options.authorizeUrl).origin;
    const server = this.serverFor();
    const port = await this.listen(server, options.port ?? 0, host);
    const redirectUri = `http://127.0.0.1:${String(port)}/callback`;
    try {
      if (McpCimd.isCimd(options.clientId)) {
        const metadata = await McpCimd.resolve(options.clientId, options.fetchImpl ?? fetch);
        if (!metadata.redirectUris.includes(redirectUri)) {
          throw new AttestError(ErrorCode.VERIFICATION_FAILED, `CIMD 未登记回调地址: ${String(redirectUri)}`);
        }
      }
      const authorizeUrl = McpOAuthPkce.authorizationUrl({
        authorizationEndpoint: options.authorizeUrl,
        clientId: options.clientId,
        redirectUri,
        challenge: pkce.challenge,
        state,
        ...(options.scopes !== undefined ? { scopes: options.scopes } : {}),
        resource: options.resource,
      });
      options.onAuthorizeUrl(authorizeUrl);
      const callback = await this.waitForCode(server, state, options.timeoutMs ?? 300_000);
      const code = this.codeOf(callback, issuer, options.requireIssuer === true);
      const token = await McpOAuthTokenClient.authorizationCode(
        {
          tokenEndpoint: options.tokenUrl,
          clientId: options.clientId,
          code,
          redirectUri,
          codeVerifier: pkce.verifier,
          resource: options.resource,
        },
        options.now ?? this.clock.now(),
      );
      const stored: McpStoredToken = {
        accessToken: token.accessToken,
        expiresAt: token.expiresAt,
        tokenEndpoint: options.tokenUrl,
        clientId: options.clientId,
        resource: options.resource,
        issuer,
        ...(token.refreshToken !== undefined ? { refreshToken: token.refreshToken } : {}),
        ...(options.scopes !== undefined ? { scopes: options.scopes } : {}),
      };
      (options.tokenStore ?? this.tokenStoreFor(host)).set(stored);
      return stored;
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  /**
   * 监听回环端口。
   * @param server http server。
   * @param port 端口（0 = 自动）。
   * @param host 宿主能力门面（端口分配）。
   * @returns 实际端口。
   */
  private async listen(server: Server, port: number, host: HostFacade): Promise<number> {
    // 端口 0：先取 Fetch 可连接的临时端口（OAuth 回调由浏览器访问，坏端口会直接打不开）。
    const safePort = port === 0 ? await host.ports.acquire('127.0.0.1') : port;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(safePort, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new AttestError(ErrorCode.NOT_READY, `MCP auth 回环服务器没有端口`);
    }
    return address.port;
  }

  /**
   * 等回调并校验 state。
   *
   * 2026-12-12 CR5/p25-6：回环端口对**同机任意进程**（以及能向 127.0.0.1 发简单跨源 GET 的
   * 页面）可达，而旧实现把任何请求都当授权响应，且 error 分支排在 state 校验之前：
   * 一条 `?error=<任意文本>` 的 GET 就能中止登录，并把攻击者文本写进 CLI/日志（错误归因错误）。
   * 现在：① 只受理 `/callback`（其它路径 404，不参与流程）；② **先**做 state 常量时间比对，
   * 不匹配即回 400 并**继续等待**（不结束登录、不写错误）；③ 通过 state 校验后才分派
   * error/授权分支。
   * @param server http server。
   * @param expectedState 期望 state。
   * @param timeoutMs 超时。
   * @returns 回调参数（code/state/iss/error）。
   */
  private async waitForCode(
    server: Server,
    expectedState: string,
    timeoutMs: number,
  ): Promise<OAuthCallback> {
    return await new Promise<OAuthCallback>((resolve, reject) => {
      let settled = false;
      const timer = this.clock.schedule(() => {
        finish(() => reject(new Error(`MCP auth 等待回调超时（${String(timeoutMs)}ms）`)));
      }, timeoutMs);
      timer.unref?.();
      /** 只结算一次；此后到达的请求一律 404（端口在 close 前不再参与流程）。 */
      const finish = (settle: () => void): void => {
        if (settled) return;
        settled = true;
        this.clock.cancel(timer);
        settle();
      };
      const onRequest = (request: IncomingMessage, response: ServerResponse): void => {
        response.setHeader('content-type', 'text/html; charset=utf-8');
        const url = request.url ?? '/';
        if (settled || (url.split('?')[0] ?? '/') !== this.CALLBACK_PATH) {
          response.statusCode = 404;
          response.end(`<h1>404</h1>`);
          return;
        }
        let callback: OAuthCallback;
        try {
          callback = McpOAuthPkce.parseCallback(`http://127.0.0.1${url}`);
        } catch {
          response.statusCode = 400;
          response.end(`<h1>回调无法解析</h1>`);
          return;
        }
        // **先**校验 state：它是防 CSRF 的唯一凭据，失败路径也不得跳过。
        if (!this.stateMatches(callback.state, expectedState)) {
          response.statusCode = 400;
          response.end(`<h1>state 不匹配</h1>`);
          return;
        }
        if (callback.error !== undefined) {
          response.end(`<h1>授权失败</h1><p>可以关闭此页。</p>`);
          finish(() => reject(new Error(`MCP auth 授权失败: ${String(callback.error)}`)));
          return;
        }
        if (callback.code === undefined || callback.code === '') {
          response.statusCode = 400;
          response.end(`<h1>缺少 code</h1>`);
          finish(() => reject(new Error(`MCP auth 回调缺少 code`)));
          return;
        }
        response.end(`<h1>授权成功</h1><p>可以关闭此页。</p>`);
        finish(() => resolve(callback));
      };
      server.on('request', onRequest);
    });
  }

  /**
   * 常量时间比较 state（长度不同直接失败）。
   * @param provided 回调里带回来的 state（可能缺失）。
   * @param expected 本次流程生成的 state。
   * @returns 一致时为 true。
   */
  private stateMatches(provided: string | undefined, expected: string): boolean {
    if (provided === undefined) return false;
    const actual = Buffer.from(provided, 'utf8');
    const want = Buffer.from(expected, 'utf8');
    return actual.length === want.length && timingSafeEqual(actual, want);
  }

  /**
   * 校验回调的 issuer（RFC 9207）并返回授权码。
   *
   * 规范：客户端 **MUST** 校验「存在的 `iss`」与记录在案的 issuer 一致；
   * `requireIssuer` 开启时，缺失 `iss` 同样拒绝（更严格的部署口径）。
   * @param callback 回调参数。
   * @param expectedIssuer 记录在案的 issuer。
   * @param requireIssuer 是否要求 iss 必须存在。
   * @returns 授权码。
   * @throws issuer 缺失（严格模式）/不匹配时抛错（不发起令牌兑换）。
   */
  private codeOf(
    callback: OAuthCallback,
    expectedIssuer: string,
    requireIssuer: boolean,
  ): string {
    if (callback.iss === undefined) {
      if (requireIssuer) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, `MCP auth 授权响应缺少 iss（RFC 9207 严格模式拒绝）`);
      }
    } else if (callback.iss !== expectedIssuer) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `MCP auth 授权响应的 iss 与记录的 issuer 不一致（拒绝兑换授权码）`);
    }
    const code = callback.code;
    if (code === undefined || code === '') {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `MCP auth 回调缺少 code`);
    }
    return code;
  }
}

export const mcpAuthorization = new McpAuthorization(
  () => createServer(),
  (host) => new McpAuthTokenStore(host.env.raw(ENV.mcpTokensFile) ?? McpAuthTokenStore.defaultPath(host.home.dir())),
  { now: () => Date.now(), schedule: (callback, ms) => setTimeout(callback, ms), cancel: (timer) => clearTimeout(timer) },
);
