import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/**
 * 模型端点 URL 的**出口守卫**（2026-12-05 CR P2：模型调用绕过 egress/凭据校验）。
 *
 * 只做两件确定能判的事（不引入 DNS/网络策略，避免误伤本地/代理部署）：
 * 1. 必须是可解析的绝对 URL；
 * 2. **禁止内嵌凭据**（`https://user:pass@host/`）——凭据应走配置的 apiKey 头，
 *    URL 里的 userinfo 会进日志、进错误消息、进代理访问日志。
 */
export class ModelEndpointGuard {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 校验并原样返回端点。
   * @param url 适配器拼好的请求 URL。
   * @returns 原 URL。
   * @throws 非法 URL 或内嵌凭据时抛 AttestError（fail-closed）。
   */
  public static assert(url: string): string {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `模型端点不是合法 URL: ${String(url)}`);
    }
    if (parsed.username !== '' || parsed.password !== '') {
      throw new AttestError(
        ErrorCode.NETWORK_ERROR,
        '模型端点 URL 不得内嵌凭据（请把密钥放到 apiKey 配置，而不是 baseUrl 的 user:pass@）',
      );
    }
    return url;
  }
}
