/**
 * MCP OAuth 令牌存储（2026-10-22，P0-3 第四片）。
 *
 * `mcp auth` 把授权码换来的令牌写到 `~/.attestkern/mcp-tokens.json`（0600），
 * `McpAuthProvider` 在 oauth 配置下按 resource 读取。文件里只有令牌与必要元数据，
 * 不含 client_secret；损坏/未知版本按空处理，不阻断启动。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { McpStoredToken } from "./mcpAuthTokenStore/mcpStoredToken.ts";
export type { McpStoredToken } from "./mcpAuthTokenStore/mcpStoredToken.ts";

import type { StoreFile } from "./mcpAuthTokenStore/storeFile.ts";

/**
 * 令牌存储（原子写、0600、容量有界）。
 */
export class McpAuthTokenStore {
  /** 令牌文件字节上限（1 MiB；超出按空处理，不整读）。 */
  public static readonly MAX_FILE_BYTES = 1024 * 1024;

  /**
   * 缺省路径（homeDir 由组合根经 host.home.dir() 注入，协议层不直连 AttestHome）。
   * @param homeDir 用户级归属根绝对路径。
   * @returns 令牌文件绝对路径。
   */
  public static defaultPath(homeDir: string): string {
    return join(homeDir, 'mcp-tokens.json');
  }

  /**
   * @param path 存储路径（由组合根经 defaultPath(host.home.dir()) 解析，测试注入临时路径）。
   */
  public constructor(private readonly path: string) {}

  /**
   * 读取指定 resource 的令牌。
   * @param resource 受保护资源标识。
   * @param issuer 期望的授权服务器 issuer（给出时，只返回 issuer 逐字匹配的令牌）。
   * @returns 令牌；不存在/损坏/issuer 不匹配为 undefined。
   */
  public get(resource: string, issuer?: string | undefined): McpStoredToken | undefined {
    const token = this.read()[resource];
    if (token === undefined) return undefined;
    if (issuer !== undefined && token.issuer !== issuer) return undefined;
    return token;
  }

  /**
   * 写入/覆盖令牌（原子 rename）。
   * @param token 令牌。
   * @returns 无返回值。
   */
  public set(token: McpStoredToken): void {
    const tokens = this.read();
    // 先删同键再加到末尾：保证「刚写入的这条」永远不会被容量淘汰误删。
    delete tokens[token.resource];
    for (const key of Object.keys(tokens)) {
      if (Object.keys(tokens).length < 50) break;
      delete tokens[key];
    }
    tokens[token.resource] = token;
    const file: StoreFile = {
      version: 1,
      tokens,
    };
    mkdirSync(dirname(this.path), { recursive: true });
    const temp = `${this.path}.tmp-${String(process.pid)}`;
    writeFileSync(temp, JSON.stringify(file, null, 2), { encoding: 'utf8', mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, this.path);
  }

  /**
   * 读取并校验文件（BOM/损坏/版本不符按空）。
   * @returns 合法令牌映射。
   */
  private read(): Record<string, McpStoredToken> {
    if (!existsSync(this.path)) return {};
    try {
      // 体积上限（2026-11-10 内存审计）：令牌文件是本机状态，正常 < 数十 KB；
      // 先 stat 再读，超大/被污染文件不整块进内存。
      if (statSync(this.path).size > McpAuthTokenStore.MAX_FILE_BYTES) return {};
      const raw = readFileSync(this.path, 'utf8').replace(/^\uFEFF/u, '');
      const parsed = JSON.parse(raw) as StoreFile;
      if (parsed.version !== 1 || typeof parsed.tokens !== 'object' || parsed.tokens === null) {
        return {};
      }
      const out: Record<string, McpStoredToken> = {};
      for (const [key, token] of Object.entries(parsed.tokens)) {
        if (
          typeof token === 'object' &&
          token !== null &&
          typeof token.accessToken === 'string' &&
          token.accessToken.trim() !== '' &&
          typeof token.expiresAt === 'number' &&
          Number.isFinite(token.expiresAt) &&
          typeof token.tokenEndpoint === 'string' &&
          typeof token.clientId === 'string' &&
          typeof token.resource === 'string' &&
          (token.issuer === undefined || typeof token.issuer === 'string') &&
          key === token.resource
        ) {
          out[key] = token;
        }
      }
      return out;
    } catch {
      return {};
    }
  }
}
