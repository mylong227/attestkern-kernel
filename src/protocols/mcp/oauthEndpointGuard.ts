
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
/** OAuth 端点安全守卫：https 强制、响应体上限、发现请求的有界等待。 */
export class OAuthEndpointGuard {
  /** 发现/令牌响应的体积上限（1 MiB）：元数据是小型 JSON，超大响应一律拒绝。 */
  public static readonly MAX_RESPONSE_BYTES = 1_048_576;

  /** 发现请求的等待上限（毫秒）。 */
  public static readonly DISCOVERY_TIMEOUT_MS = 10_000;

  // 纯静态类：全部入口均为 static，任何路径都不会实例化，构造器体运行期不可达。
  /* v8 ignore next 1 */
  private constructor() {}

  /**
   * 断言端点可安全投递凭据：必须 https；回环 http 仅限本机开发。
   *
   * 2026-11-07 审计 P1-16：token/authorize 端点此前不校验协议，配成 `http://` 会把
   * `client_secret` / 授权码明文送上网络。
   *
   * @param rawUrl 端点地址。
   * @param label 用途标签（错误归因）。
   * @returns 无返回值（安全时静默通过）。
   * @throws Error 非法 URL 或非 https（回环 http 除外）。
   */
  public static assertSecure(rawUrl: string, label: string): void {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `${String(label)} 不是合法 URL: ${String(rawUrl)}`);
    }
    if (url.protocol === 'https:') {
      return;
    }
    if (url.protocol === 'http:' && OAuthEndpointGuard.isLoopback(url.hostname)) {
      return;
    }
    throw new AttestError(ErrorCode.EGRESS_BLOCKED, 
      `${String(label)} 必须使用 https（凭据/授权码不得明文出网）: ${String(url.origin)}`,
    );
  }

  /**
   * 校验响应体在上限内（`content-length` 预检 + 实际长度复检）。
   *
   * @param text 已读取的响应体文本。
   * @param label 用途标签。
   * @returns 无返回值（在上限内时静默通过）。
   * @throws Error 超过 {@link OAuthEndpointGuard.MAX_RESPONSE_BYTES}。
   */
  public static assertBodyWithinLimit(text: string, label: string): void {
    if (Buffer.byteLength(text, 'utf8') > OAuthEndpointGuard.MAX_RESPONSE_BYTES) {
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED, `${String(label)} 响应体超过 ${String(OAuthEndpointGuard.MAX_RESPONSE_BYTES)} 字节上限`);
    }
  }

  /**
   * 有界读取响应体文本：先看 `content-length`，再流式累计；超限立即取消读取。
   *
   * 2026-12-12 CR2 M6：`response.text()` 会先把整块 body 读进内存，1 MiB 上限在 OOM 之后才生效；
   * 资源元数据/令牌端点由**被连接的第三方域**提供，必须读前拒绝。
   * @param response fetch 响应。
   * @param label 用途标签。
   * @returns 响应体文本（≤ {@link OAuthEndpointGuard.MAX_RESPONSE_BYTES} 字节）。
   * @throws AttestError 声明或实际长度超限时。
   */
  public static async readText(response: Response, label: string): Promise<string> {
    const declared = response.headers.get('content-length');
    if (declared !== null) {
      const bytes = Number(declared);
      if (Number.isFinite(bytes) && bytes > OAuthEndpointGuard.MAX_RESPONSE_BYTES) {
        throw new AttestError(ErrorCode.LIMIT_EXCEEDED, `${String(label)} 响应声明长度 ${String(bytes)} 超过 ${String(OAuthEndpointGuard.MAX_RESPONSE_BYTES)} 字节上限`);
      }
    }
    if (response.body === null) {
      const text = await response.text();
      OAuthEndpointGuard.assertBodyWithinLimit(text, label);
      return text;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > OAuthEndpointGuard.MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new AttestError(ErrorCode.LIMIT_EXCEEDED, `${String(label)} 响应体超过 ${String(OAuthEndpointGuard.MAX_RESPONSE_BYTES)} 字节上限（流式读取中止）`);
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
  }

  /**
   * 主机名是否为本机回环（明确定义，避免各文件各写一份）。
   * @param hostname URL.hostname（可能带 IPv6 方括号）。
   * @returns 回环时为 true。
   */
  public static isLoopback(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/gu, '');
    return host === '127.0.0.1' || host === '::1' || host === 'localhost';
  }
}
